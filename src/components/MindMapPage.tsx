import { useState, useRef, useCallback, useEffect } from 'react';
import type { CSSProperties } from 'react';
import type { MindMapNode, MindMapData } from '../types';
import { getMindMap, saveMindMap } from '../store';
import { useSettings } from '../settings';
import { uid } from '../uid';
import { autoArrangeNodes } from './mindmap/autoArrange';
import { MindMapToolbar } from './mindmap/MindMapToolbar';
import { MindMapNodeView } from './mindmap/MindMapNodeView';

// Downscale oversized images client-side so they don't balloon localStorage.
// Max dimension 600px, output JPEG ~0.82 quality.
async function resizeImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const MAX = 600;
  const scale = Math.min(1, MAX / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.82);
}

// All ids reachable as children/grandchildren/... of `id`.
function descendantIds(nodes: MindMapNode[], id: string): Set<string> {
  const set = new Set<string>();
  const walk = (pid: string) => {
    for (const n of nodes) {
      if (n.parentId === pid) {
        set.add(n.id);
        walk(n.id);
      }
    }
  };
  walk(id);
  return set;
}

// A reparent is valid only if it doesn't point a node at itself, its current
// parent (no-op), or one of its own descendants (which would form a cycle).
function isValidReparent(nodes: MindMapNode[], childId: string, targetId: string): boolean {
  if (targetId === childId) return false;
  const child = nodes.find(n => n.id === childId);
  if (child && child.parentId === targetId) return false;
  return !descendantIds(nodes, childId).has(targetId);
}

// Topmost node whose box contains the given canvas-local point, or null.
function nodeAtPoint(data: MindMapData, localX: number, localY: number, cx: number, cy: number): string | null {
  for (let i = data.nodes.length - 1; i >= 0; i--) {
    const n = data.nodes[i];
    const sx = n.x * data.zoom + data.viewX + cx - (n.width * data.zoom) / 2;
    const sy = n.y * data.zoom + data.viewY + cy - (n.height * data.zoom) / 2;
    if (localX >= sx && localX <= sx + n.width * data.zoom && localY >= sy && localY <= sy + n.height * data.zoom) {
      return n.id;
    }
  }
  return null;
}

export function MindMapPage() {
  const [settings] = useSettings();
  const [data, setData] = useState<MindMapData>(() => getMindMap());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Reparenting a connection: the node whose parent-link is being dragged,
  // the live cursor position (canvas-local), and the hovered valid drop target.
  const [rewiring, setRewiring] = useState<string | null>(null);
  const [rewirePos, setRewirePos] = useState<{ x: number; y: number } | null>(null);
  const [rewireTarget, setRewireTarget] = useState<string | null>(null);
  // Measured canvas size, kept in state so render math reacts to resizes
  // instead of reading the ref during render.
  const [wrapSize, setWrapSize] = useState({ w: window.innerWidth, h: window.innerHeight - 100 });
  const panStart = useRef({ x: 0, y: 0 });
  const dragOffset = useRef({ x: 0, y: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);

  const selected = data.nodes.find(n => n.id === selectedId) || null;

  // Latest data for window-level move handler without re-subscribing each change.
  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  // Track the canvas size for the screen-coordinate math.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setWrapSize({ w: rect.width, h: rect.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const persist = useCallback((d: MindMapData) => {
    setData(d);
    saveMindMap(d);
  }, []);

  const updateNode = useCallback((id: string, updates: Partial<MindMapNode>) => {
    setData(prev => {
      const next = {
        ...prev,
        nodes: prev.nodes.map(n => n.id === id ? { ...n, ...updates } : n),
      };
      saveMindMap(next);
      return next;
    });
  }, []);

  const addChild = () => {
    if (!selectedId) return;
    const parent = data.nodes.find(n => n.id === selectedId);
    if (!parent) return;
    const angle = Math.random() * Math.PI * 2;
    const dist = 200;
    const newNode: MindMapNode = {
      id: uid(),
      text: 'New thought',
      x: parent.x + Math.cos(angle) * dist,
      y: parent.y + Math.sin(angle) * dist,
      width: 120,
      height: 120,
      fontSize: 16,
      color: '#2d3436',
      textColor: '#e8e8f0',
      parentId: selectedId,
    };
    persist({ ...data, nodes: [...data.nodes, newNode] });
    setSelectedId(newNode.id);
    setEditingId(newNode.id);
  };

  const deleteNode = useCallback(() => {
    if (!selectedId || selectedId === 'root') return;
    const toDelete = new Set<string>();
    const collect = (id: string) => {
      toDelete.add(id);
      data.nodes.filter(n => n.parentId === id).forEach(n => collect(n.id));
    };
    collect(selectedId);
    persist({ ...data, nodes: data.nodes.filter(n => !toDelete.has(n.id)) });
    setSelectedId(null);
  }, [selectedId, data, persist]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Delete' && selectedId && selectedId !== 'root' && !editingId) {
        deleteNode();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedId, editingId, deleteNode]);

  const handleAddImage = () => {
    if (!selectedId) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await resizeImage(file);
        updateNode(selectedId, { imageUrl: dataUrl });
      } catch {
        alert('Could not process that image.');
      }
    };
    input.click();
  };

  const autoArrange = () => {
    persist({ ...data, nodes: autoArrangeNodes(data.nodes) });
  };

  // Pan handlers
  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.target === wrapRef.current || (e.target as HTMLElement).tagName === 'svg') {
      setPanning(true);
      panStart.current = { x: e.clientX - data.viewX, y: e.clientY - data.viewY };
      setSelectedId(null);
    }
  };

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (panning) {
      const vx = e.clientX - panStart.current.x;
      const vy = e.clientY - panStart.current.y;
      setData(prev => ({ ...prev, viewX: vx, viewY: vy }));
    }
    if (dragging) {
      setData(prev => {
        const next = {
          ...prev,
          nodes: prev.nodes.map(n =>
            n.id === dragging
              ? {
                  ...n,
                  x: (e.clientX - dragOffset.current.x - prev.viewX) / prev.zoom - (wrapRef.current?.getBoundingClientRect().width || 0) / 2 / prev.zoom,
                  y: (e.clientY - dragOffset.current.y - prev.viewY) / prev.zoom - (wrapRef.current?.getBoundingClientRect().height || 0) / 2 / prev.zoom,
                }
              : n
          ),
        };
        return next;
      });
    }
    if (rewiring) {
      const rect = wrapRef.current?.getBoundingClientRect();
      if (!rect) return;
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      setRewirePos({ x: localX, y: localY });
      const hit = nodeAtPoint(dataRef.current, localX, localY, rect.width / 2, rect.height / 2);
      setRewireTarget(hit && isValidReparent(dataRef.current.nodes, rewiring, hit) ? hit : null);
    }
  }, [panning, dragging, rewiring]);

  const handleMouseUp = useCallback(() => {
    if (panning) {
      setPanning(false);
      saveMindMap(data);
    }
    if (dragging) {
      setDragging(null);
      saveMindMap(data);
    }
    if (rewiring) {
      if (rewireTarget) updateNode(rewiring, { parentId: rewireTarget });
      setRewiring(null);
      setRewirePos(null);
      setRewireTarget(null);
    }
  }, [panning, dragging, data, rewiring, rewireTarget, updateNode]);

  // Grab a connection line to re-route the child's parent link.
  const handleLineMouseDown = (childId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSelectedId(childId);
    setRewiring(childId);
    setRewirePos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    setRewireTarget(null);
  };

  useEffect(() => {
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [handleMouseMove, handleMouseUp]);

  const handleWheel = (e: React.WheelEvent) => {
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    setData(prev => {
      const next = { ...prev, zoom: Math.max(0.2, Math.min(3, prev.zoom * delta)) };
      saveMindMap(next);
      return next;
    });
  };

  const handleNodeMouseDown = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedId(id);
    const node = data.nodes.find(n => n.id === id)!;
    const rect = wrapRef.current!.getBoundingClientRect();
    const screenX = (node.x + rect.width / 2 / data.zoom) * data.zoom + data.viewX;
    const screenY = (node.y + rect.height / 2 / data.zoom) * data.zoom + data.viewY;
    dragOffset.current = { x: e.clientX - screenX, y: e.clientY - screenY };
    setDragging(id);
  };

  const centerX = wrapSize.w / 2;
  const centerY = wrapSize.h / 2;
  // Background dot grid, anchored to the map origin so it moves with pan/zoom.
  const gridStyle = {
    '--grid-x': `${data.viewX + centerX}px`,
    '--grid-y': `${data.viewY + centerY}px`,
    '--grid-size': `${28 * data.zoom}px`,
    '--grid-zoom': Math.max(0.6, Math.min(1.6, data.zoom)),
  } as CSSProperties;

  return (
    <div className="mindmap-page">
      <MindMapToolbar
        selected={selected}
        onAddChild={addChild}
        onDelete={deleteNode}
        onAutoArrange={autoArrange}
        onAddImage={handleAddImage}
        onUpdateNode={updates => selected && updateNode(selected.id, updates)}
      />

      <div
        className="mindmap-canvas-wrap"
        ref={wrapRef}
        style={gridStyle}
        onMouseDown={handleMouseDown}
        onWheel={handleWheel}
      >
        {/* SVG lines */}
        <svg className="mindmap-canvas" style={{ pointerEvents: 'none' }}>
          {data.nodes.filter(n => n.parentId).map(node => {
            const parent = data.nodes.find(p => p.id === node.parentId);
            if (!parent) return null;
            // The line being rewired is replaced by the live drag line below.
            if (rewiring === node.id) return null;
            const x1 = (parent.x) * data.zoom + data.viewX + centerX;
            const y1 = (parent.y) * data.zoom + data.viewY + centerY;
            const x2 = (node.x) * data.zoom + data.viewX + centerX;
            const y2 = (node.y) * data.zoom + data.viewY + centerY;
            return (
              <g key={`line-${node.id}`}>
                <line className="mindmap-line" x1={x1} y1={y1} x2={x2} y2={y2} />
                {/* Wide transparent hit area so the line is easy to grab. */}
                <line
                  className="mindmap-line-hit"
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  onMouseDown={e => handleLineMouseDown(node.id, e)}
                />
              </g>
            );
          })}

          {/* Highlight ring around a valid drop target */}
          {rewireTarget && (() => {
            const t = data.nodes.find(n => n.id === rewireTarget);
            if (!t) return null;
            const tx = t.x * data.zoom + data.viewX + centerX;
            const ty = t.y * data.zoom + data.viewY + centerY;
            const r = (Math.max(t.width, t.height) * data.zoom) / 2 + 6;
            return <circle className="mindmap-rewire-target" cx={tx} cy={ty} r={r} />;
          })()}

          {/* Live rewire line: child end anchored, free end follows the cursor */}
          {rewiring && rewirePos && (() => {
            const child = data.nodes.find(n => n.id === rewiring);
            if (!child) return null;
            const x2 = child.x * data.zoom + data.viewX + centerX;
            const y2 = child.y * data.zoom + data.viewY + centerY;
            return (
              <line
                className={`mindmap-line-rewire ${rewireTarget ? 'valid' : ''}`}
                x1={rewirePos.x}
                y1={rewirePos.y}
                x2={x2}
                y2={y2}
              />
            );
          })()}
        </svg>

        {/* Nodes */}
        {data.nodes.map(node => {
          const screenX = (node.x) * data.zoom + data.viewX + centerX - (node.width * data.zoom) / 2;
          const screenY = (node.y) * data.zoom + data.viewY + centerY - (node.height * data.zoom) / 2;
          return (
            <MindMapNodeView
              key={node.id}
              node={node}
              isSelected={node.id === selectedId}
              isEditing={editingId === node.id}
              zoom={data.zoom}
              screenX={screenX}
              screenY={screenY}
              onMouseDown={e => handleNodeMouseDown(node.id, e)}
              onDoubleClick={e => { e.stopPropagation(); setEditingId(node.id); }}
              onTextChange={text => updateNode(node.id, { text })}
              onEditEnd={() => setEditingId(null)}
            />
          );
        })}
      </div>

      {settings.showHints && (
        <div className="hint-row mindmap-hint">
          Click a node to select · Double-click to edit · Drag to move · Drag a connection line to re-parent · Scroll to zoom · Delete key removes selected
        </div>
      )}
    </div>
  );
}
