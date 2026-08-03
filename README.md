# <img src="beast-eye.svg" width="28"> EverythingTracker

Your command center for tasks, timers, stats and mind-mappable thoughts
Available for download at: **[EverythingTracker.exe](https://github.com/Tsidia/EverythingTracker/releases/latest/download/EverythingTracker.exe)**

Try before you download: **[online demo](https://tsidia.github.io/EverythingTracker/)**

---

## Why?

**Give them the middle finger** Do you hate making accounts? Do you hate ads? Do you hate paying subscriptions for features that used to be free? Do you hate having your data stolen, sold and fed into AI? You're gonna love this.

**All your stuff in one place** Forget notepad, timers, productivity trackers, you can plan your whole life from right here.

**Dopamine psychosis** All the dark patterns you'd see in a gatcha. Become addicted to making your life better.

---

## Features

- **Daily task list**

<img width="1919" height="769" alt="image" src="https://github.com/user-attachments/assets/1f84c3ae-13ec-48a5-b9f4-34b04d5b8589" />

- **Focus timer**

<img width="1909" height="884" alt="image" src="https://github.com/user-attachments/assets/54c421ba-d666-4216-b8ef-81f94d5c459a" />

- **Meditation mode**

<img width="1894" height="878" alt="image" src="https://github.com/user-attachments/assets/e10d07dd-11b5-4bb2-905b-43223e224ca6" />

- **Streak tracking**

<img width="1899" height="782" alt="image" src="https://github.com/user-attachments/assets/606cba36-e3bf-40d9-92af-e01fa501c2a6" />

- **Rest days**

<img width="1898" height="783" alt="image" src="https://github.com/user-attachments/assets/cc3e03a4-ef92-4af9-af63-37709482ae12" />

- **Stats page**

<img width="1904" height="796" alt="image" src="https://github.com/user-attachments/assets/f5289b9c-ec45-443d-b634-9496a1f74d25" />

- **Mind map**

<img width="1902" height="786" alt="image" src="https://github.com/user-attachments/assets/ebee800f-c825-42f2-9fb1-28474ab23392" />

- **Access from all devices on your wifi (optional)**

## Install

Download and run the exe. When you run it for the first time you may receive a warning about running unknown software. I'm not rich enough to have it certified :(

### Running from source (if you're a dev)

```
npm install
npm run dev                        # web app alone, localStorage mode
npm run build                      # the static bundle (what GitHub Pages serves)
pip install -r server/requirements.txt
python server/tracker.py           # desktop server; serves dist/, so build first
pip install pyinstaller && npm run build:exe
```

The last command produces `server/release/EverythingTracker.exe` with the web bundle baked in. The web app switches to server mode whenever `./api/ping` answers next to it, so the same build works on GitHub Pages, behind the desktop server, and behind the Tsidia hub.

## Data layout

- Tracker data: `%APPDATA%\EverythingTracker\data.json` (days, mind map, settings; the same shape as an exported backup).
- Access key: `%APPDATA%\EverythingTracker\ui.key` (carried by the launch URL).
- Paired devices: `%APPDATA%\EverythingTracker\sessions.json` (tokens only, revocable in Settings).
- Server config: `%APPDATA%\EverythingTracker\config.json`.
- Tsidia hub app manifests: `%APPDATA%\Tsidia\apps\`.
- In the demo, everything lives in the browser's localStorage instead.

## License

MIT. Use it, fork it, steal its kindeys.
