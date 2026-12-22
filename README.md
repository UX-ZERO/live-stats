# Live Stats

**Live Stats** is a local Discord Phoenix / Sunbird statistics dashboard. It brings Discord account activity, messaging statistics, game and streaming time, Discord usage time, Windows system performance, and Discord process performance together in one set of live dashboards.

The project has two components:

1. **Live-Stats.js** - the Sunbird / Discord Phoenix plugin. It collects Discord activity and displays the dashboards.
2. **LiveStats-Local.ps1** - the Windows companion helper. It supplies PC and Windows telemetry that a JavaScript plugin cannot read directly.

> [!IMPORTANT]
> **Install both components for the complete Live Stats experience.** Install and enable Live-Stats.js in Sunbird, and install LiveStats-Local.ps1 on Windows using the setup guide below. The JavaScript plugin can still collect Discord-side statistics without the helper, but PC performance, Windows uptime, foreground-app, input-idle, and accurate foreground/active-use measurements require the PowerShell helper to be running.

---

## Contents

- [What Live Stats tracks](#what-live-stats-tracks)
- [How the two components work together](#how-the-two-components-work-together)
- [Requirements](#requirements)
- [Installation guide](#installation-guide)
  - [1. Install the Sunbird plugin](#1-install-the-sunbird-plugin)
  - [2. Download the Windows helper](#2-download-the-windows-helper)
  - [3. Run the helper from Downloads or Desktop](#3-run-the-helper-from-downloads-or-desktop)
  - [4. Select option 1](#4-select-option-1)
  - [5. Verify the local connection](#5-verify-the-local-connection)
  - [6. Open the dashboards](#6-open-the-dashboards)
- [Dashboard reference](#dashboard-reference)
- [Plugin settings](#plugin-settings)
- [Data collection and accuracy](#data-collection-and-accuracy)
- [Privacy and local networking](#privacy-and-local-networking)
- [Updating Live Stats](#updating-live-stats)
- [Uninstalling](#uninstalling)
- [Troubleshooting](#troubleshooting)
- [Project files and downloads](#project-files-and-downloads)

---

## What Live Stats tracks

Live Stats separates information into four dashboards that can be opened independently.

### PC Performance

Uses the Windows helper to display system-wide and Discord-specific telemetry, including:

- Total system CPU utilization.
- System RAM usage, including used and total memory.
- System GPU utilization and dedicated GPU memory usage, when exposed by Windows.
- Discord CPU utilization across detected Discord processes.
- Discord memory usage: working set and private memory.
- Discord GPU utilization, dedicated GPU memory, and shared GPU memory, when available.
- Number of detected Discord processes.
- Detected GPU adapter names.
- Current foreground application.
- Whether Discord is currently the foreground application.
- Time since the last keyboard or mouse input.
- Windows system uptime.
- Discord API round-trip time and local helper request time.

GPU counters depend on the Windows performance provider and graphics driver. Some GPU values may show as unavailable on systems where Windows does not expose the corresponding counter. This does not necessarily mean the helper is broken.

### Account Activity

Provides an overview of messaging activity and contacts:

- Direct messages sent by the signed-in account.
- Direct messages received from other users.
- Total observed DM messages.
- Unique DM contacts.
- Contacts ranked by observed message volume.
- Messages sent by the signed-in account in Discord servers.
- Servers ranked by the number of messages you sent.
- Current Discord streaming activity and its tracked duration.

The server message ranking counts **only messages authored by your own signed-in Discord account**. Messages from other server members are excluded.

DM statistics include counts and contact metadata, not message content. Live Stats does not save the text, attachments, or contents of your direct messages.

### Game Activity

Tracks Discord game activity observed while the plugin is running:

- Currently detected game.
- Total observed playtime per game.
- Number of tracked game sessions.
- Current session duration.
- Games ranked by tracked playtime.
- Last observed play time for each game.

Game detection relies on activity information published by Discord for your account. A game that is not being published as Discord activity may not be detected.

### Uptime

Shows usage and activity time accumulated while Live Stats is running:

- Total time the Live Stats plugin has been running inside Discord.
- Time Discord was the foreground application.
- Active Discord time, which requires Discord to be in the foreground and recent keyboard or mouse input.
- Active PC time, based on recent system input regardless of which application is in the foreground.
- Average tracked Discord runtime per day.
- Current-session runtime and activity time.
- Windows system uptime, provided by the PowerShell helper.

**Important:** this is tracked usage time, not a way to reconstruct all historical Discord uptime. Time before installing/enabling the plugin, while the plugin is disabled, or while Discord is closed cannot be recovered.

### History periods

Account Activity, Game Activity, and Uptime support these reporting periods:

- Past 2 weeks.
- Past 1 month.
- Past 3 months.

Daily statistics are retained for up to **90 days**. The plugin saves its history in Sunbird's local plugin storage.

---

## How the two components work together

| Component | Purpose | Needed for |
|---|---|---|
| **Live-Stats.js** | Runs inside Sunbird / Discord Phoenix, listens for supported Discord activity events, stores statistics, and displays the dashboards. | All Live Stats dashboards and Discord-side tracking. |
| **LiveStats-Local.ps1** | Runs locally on Windows and provides PC performance and Windows activity information over a loopback-only HTTP endpoint. | PC Performance telemetry, Windows uptime, foreground-app detection, input-idle data, and foreground/active-use measurements. |

The plugin reads the helper at:

**http://127.0.0.1:8766/stats**

The JavaScript plugin polls this local endpoint approximately every 3 seconds. The helper does not need to be launched manually every time once its automatic startup task has been installed.

If the helper is not installed or is not running, the PC Performance dashboard will show that the local PC helper is not connected. Discord-side tracking can continue, but the complete feature set will not be available.

---

## Requirements

### Sunbird / Discord Phoenix

- A Sunbird / Discord Phoenix build that supports the plugin APIs and permissions declared in Live-Stats.js.
- The Live Stats plugin installed and enabled.
- Gateway access for Discord activity events and Discord read access for the metadata lookups used by the plugin.
- Desktop Sunbird is recommended. Separate floating dashboard windows depend on desktop UI support; builds without floating-panel support may use the available page fallback.

### Windows helper

- Windows PowerShell **5.1** or later.
- The Windows Task Scheduler components used by the helper.
- The downloaded LiveStats-Local.ps1 file.

The PowerShell helper is Windows-only. It is not required for Discord-side message and game tracking, but it is required for the Windows telemetry features.

---

## Installation guide

Complete the steps in order. **Do not install only the JavaScript plugin if you want PC performance and Windows activity statistics. Both components are required for the full setup.**

### 1. Install the Sunbird plugin

1. Open Sunbird.
2. Open the settings.
3. Open "Plugins" in the Sunbird Settings.
4. Click on Install from URL:
<img width="709" height="132" alt="Screenshot 2026-12-22 042620" src="https://github.com/user-attachments/assets/0ae80666-1185-4269-b3fc-faea36923875" />

5. Paste this: https://github.com/UX-ZERO/live-stats/blob/main/Live-Stats.js
6. Click on Install Plugin.
7. Keep Sunbird running while completing the Windows helper setup.

Now you should be able to see Live Stats in your plugin library, follow the guide below to unlock full functionality of the plugin.

### 2. Download the Windows helper

Download **LiveStats-Local.ps1** from the latest GitHub release:

[Download LiveStats-Local.ps1](https://github.com/UX-ZERO/live-stats/releases/latest/download/LiveStats-Local.ps1)

Save the file somewhere convenient. The commands below assume that it is in either your **Downloads** folder or your **Desktop**.

You can also find all release assets on the [GitHub Releases page](https://github.com/UX-ZERO/live-stats/releases).

### 3. Run the helper from Downloads or Desktop

Open **Windows PowerShell** and use the command matching the folder where you saved the file.

**If LiveStats-Local.ps1 is in Downloads:**

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\Downloads\LiveStats-Local.ps1"
~~~

**If LiveStats-Local.ps1 is on your Desktop:**

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\Desktop\LiveStats-Local.ps1"
~~~

These commands start the helper's setup menu. They do not require you to move the script into a special folder first.

### 4. Select option 1

When the Live Stats menu appears, select:

**1. Install and start invisibly with Windows**

The helper will then:

1. Create its installation directory under your Windows local application data folder:
   **%LOCALAPPDATA%\LiveStatsLocal**
2. Copy LiveStats-Local.ps1 into that directory.
3. Generate a small Windows Script Host launcher to start the server without showing a PowerShell window.
4. Register a Windows Task Scheduler task named **LiveStatsLocal** for the current Windows user.
5. Start the local telemetry server and check that its health endpoint responds.
6. Exit the setup window after successful installation.

**You do not need to keep a PowerShell window open.** After option 1 completes, the telemetry server runs as a hidden background process. The scheduled task starts it automatically when that Windows user signs in. It is configured to run in the interactive user session without requesting elevated privileges.

The original downloaded script can remain in Downloads or on the Desktop. The installed copy is stored in the Live Stats installation directory.

> [!TIP]
> For normal everyday use, choose option 1. Option 2 is intended only for temporary manual testing and keeps a visible PowerShell session open.

### 5. Verify the local connection

After installation, open this address in a browser on the same PC:

[http://127.0.0.1:8766/health](http://127.0.0.1:8766/health)

A working helper should return a small JSON response similar to:

~~~json
{"service":"LiveStatsLocal","status":"ok","version":1}
~~~

You can also view the current telemetry response at:

[http://127.0.0.1:8766/stats](http://127.0.0.1:8766/stats)

If the health address responds successfully, the local helper is running. Return to Sunbird and open Live Stats. The PC dashboard should connect automatically.

### 6. Open the dashboards

There are two ways to open Live Stats:

- Click the **Live Stats** button added to the Sunbird header.
- Open the Live Stats plugin settings and use **Open Live Stats**.

The overview window provides buttons for:

- **PC Performance**
- **Account Activity**
- **Game Activity**
- **Uptime**

Each dashboard can be opened separately. On supported desktop builds, the windows can be moved, minimized, and closed independently. The data continues to be collected while the plugin remains enabled, even if a dashboard window is closed.

---

## Dashboard reference

### Overview

The overview gives you a quick status of the signed-in account and whether the local PC telemetry helper is connected. It is the starting point for opening the individual dashboards.

### PC Performance details

The PC Performance dashboard separates system-wide measurements from Discord process measurements.

**System measurements**
- CPU usage.
- RAM usage and capacity.
- GPU usage.
- Dedicated GPU memory usage, where supported.
- Windows uptime.

**Discord measurements**
- CPU usage across detected Discord processes.
- Working-set and private memory.
- GPU usage and GPU memory attributed to Discord processes, where supported.
- Number of detected Discord processes.

**Foreground and latency**
- Foreground application process name.
- Whether Discord is the foreground application.
- Windows input-idle time.
- Discord API round-trip measurement.
- Time taken to request telemetry from the local helper.

Discord API round-trip time is measured using a lightweight authenticated Discord API request. It is not the Discord WebSocket heartbeat ping and should not be interpreted as a complete measurement of internet connection quality.

### Account Activity details

The contact list is ranked by observed messages in the selected period. It can show sent and received counts separately, total messages, and the last observed interaction.

The server list is ranked by messages sent by your own account. It does not count messages from other people.

The tracking period begins when the plugin is active and able to observe the relevant gateway events. Live Stats does not download and recount your complete Discord message history.

### Game Activity details

Game time is accumulated while the plugin observes your own published Discord game activity. If Discord does not publish a game's activity, Live Stats cannot reliably identify that game from this event stream.

### Uptime details

The dashboard distinguishes between:
- **Runtime:** time counted while the Live Stats plugin is active inside Discord.
- **Foreground time:** time Discord is the active foreground application.
- **Active Discord time:** foreground time during which recent keyboard or mouse input is also detected.
- **Active PC time:** time with recent system input, regardless of which application is currently in the foreground.
- **Windows uptime:** time since Windows last booted, supplied by the helper.

Foreground and input-based measurements require the Windows helper. The active-input threshold can be adjusted in plugin settings.

---

## Plugin settings

Open the Live Stats settings in Sunbird to configure tracking.

| Setting | Default | Description |
|---|---:|---|
| Enable PC performance telemetry | On | Enables requests to the local PowerShell helper. |
| Local telemetry endpoint | http://127.0.0.1:8766/stats | Address used to retrieve local Windows telemetry. Keep the default unless you deliberately configured a different helper port. |
| Track direct messages and contacts | On | Counts observed DM messages and maintains local contact totals and display names. Message content is not saved. |
| Track game activity | On | Tracks your own published Discord game activity and observed playtime. |
| Track messages you send in servers | On | Counts only messages authored by your signed-in account in server channels. |
| Track streaming activity time | On | Tracks Discord streaming activities separately from game activity. |
| Track Discord foreground and active time | On | Uses helper data to count Discord foreground time and foreground time with recent input. |
| Active input idle threshold | 300 seconds | Maximum time since keyboard or mouse input for counting active use. Adjustable from 30 to 1,800 seconds in 30-second steps. |
| Reset all tracked data for this account | — | Clears stored statistics for the currently selected Discord account after confirmation. |

Disabling a tracking setting stops that category from being collected while it is disabled. Re-enabling it resumes observation; it does not fill in the period when tracking was off.

---

## Data collection and accuracy

Live Stats is designed to record activity it can observe while the plugin is running.

- The plugin refreshes the local PC telemetry approximately every 3 seconds.
- Discord API latency is sampled approximately every 30 seconds.
- Stored statistics are normally saved at intervals of approximately 60 seconds and when the plugin unloads.
- Daily history is retained for up to 90 days.
- Data is stored separately for each Discord account observed by the plugin.
- Message counts are based on observed Discord gateway events, not a full historical scan.
- Game and streaming time is based on activity updates observed by the plugin.
- Runtime is counted only while the plugin is active. Periods when Discord is closed or the plugin is disabled are not reconstructed.
- Some system and GPU counters depend on Windows performance providers and hardware drivers and may be unavailable.

For these reasons, Live Stats should be treated as an ongoing activity tracker, not as a retroactive audit of all past Discord usage.

---

## Privacy and local networking

Live Stats keeps its statistics in Sunbird's local plugin storage and uses a local Windows helper for PC telemetry.

- The PowerShell helper listens only on **127.0.0.1** (localhost), on port **8766** by default. It is not configured to listen on your LAN or public network interfaces.
- The JavaScript plugin retrieves PC telemetry from the local endpoint on the same computer.
- The helper reads performance information, detected Discord process information, the foreground process name, Windows uptime, and time since the last keyboard or mouse input.
- Discord message content, attachments, and DM text are not saved by Live Stats. DM and server tracking stores counts and relevant contact/server identifiers and display names.
- Server message totals include only messages authored by your own signed-in account.
- The project does not require a separate Live Stats cloud account or remote telemetry server.

The plugin still uses Sunbird's Discord APIs to observe activity and retrieve the Discord metadata needed for its features. The local helper is specifically for Windows telemetry; it is not a replacement for the plugin.

---

## Updating Live Stats

### Updating the JavaScript plugin

When installed through the **UX-ZERO/live-stats** repository, check Sunbird's plugin update interface for available Live Stats updates and apply them using the normal Sunbird update flow.

You can also review the [latest release](https://github.com/UX-ZERO/live-stats/releases/latest).

### Updating the PowerShell helper

The helper is a separate Windows download and must be updated separately:

1. Download the newest LiveStats-Local.ps1 from the [latest release](https://github.com/UX-ZERO/live-stats/releases/latest/download/LiveStats-Local.ps1).
2. Run it from its new location using the Downloads or Desktop command shown in the installation guide.
3. Select option **1** again.

The installer stops the previous helper, replaces the installed script and launcher, refreshes the scheduled task, and starts the updated background server. You do not need to leave a PowerShell window open after the setup completes.

---

## Uninstalling

To remove the Windows helper and its automatic startup:

1. Run the original downloaded LiveStats-Local.ps1 from Downloads or Desktop using the matching command above.
2. Select option **3. Uninstall Live Stats**.
3. Confirm with **Y** when prompted.

The helper stops its scheduled task and background server, removes the installed files under **%LOCALAPPDATA%\LiveStatsLocal**, and removes the automatic startup task. The original downloaded LiveStats-Local.ps1 file is not deleted automatically; remove it yourself if you no longer need it.

To remove the JavaScript plugin, disable or uninstall **Live Stats** through Sunbird's plugin manager.

Uninstalling the helper does not automatically erase statistics already saved in Sunbird. Use **Reset all tracked data for this account** in the plugin settings if you also want to clear the current account's stored Live Stats data.

---

## Troubleshooting

### PC Performance says the helper is not connected

1. Confirm that LiveStats-Local.ps1 has been installed and that you selected option **1**.
2. Open [http://127.0.0.1:8766/health](http://127.0.0.1:8766/health) in a browser on the same PC.
3. If the health endpoint does not respond, run the helper again and select option 1 to repair/restart its installation.
4. In Live Stats settings, make sure **Enable PC performance telemetry** is on.
5. Confirm that the endpoint is exactly **http://127.0.0.1:8766/stats** unless you intentionally changed the helper port and plugin setting to match.

The helper log is stored at:

**%LOCALAPPDATA%\LiveStatsLocal\LiveStats-Local.log**

### The health endpoint does not open

- Make sure the helper was installed successfully.
- Check whether another application is already using port 8766.
- Run the helper again and select option 1. The installer checks the endpoint after starting the scheduled task.
- Review the helper log for startup or socket errors.

### PC metrics connect, but GPU values are unavailable

Windows and the graphics driver do not expose every GPU performance counter on every system. GPU utilization or memory fields may therefore show as unavailable while CPU, RAM, process, and other telemetry continue to work. Check that the graphics driver is current and that Windows GPU performance counters are available.

### Discord foreground or active time is not increasing

These measurements require the helper. Confirm that the PC dashboard is connected, **Track Discord foreground and active time** is enabled, and the idle threshold is appropriate for your usage. Foreground time increases only while a detected Discord process is the foreground application. Active Discord time additionally requires recent keyboard or mouse input within the configured threshold.

### DM or server message totals are empty

- Make sure the relevant tracking setting is enabled.
- The plugin counts messages it observes after it is installed and enabled; it does not backfill your complete message history.
- Server totals include only messages you send from the signed-in account.
- DM and server data may take time to accumulate as new messages are observed.

### A game is not being detected

Make sure Discord is publishing your game as your account's activity. Live Stats relies on Discord presence activity updates and cannot identify every locally running game independently. Some Sunbird builds may also limit access to outgoing presence updates, which can reduce game-detection coverage.

### The setup window closes but the helper is not running

Open the health endpoint first. If it does not respond, run the downloaded helper again and select option 1. If the problem persists, inspect the log file under **%LOCALAPPDATA%\LiveStatsLocal** and check Windows Task Scheduler for the **LiveStatsLocal** task.

---

## Project files and downloads

- **Repository:** [UX-ZERO/live-stats](https://github.com/UX-ZERO/live-stats)
- **Latest release:** [GitHub Releases](https://github.com/UX-ZERO/live-stats/releases/latest)
- **Live-Stats.js:** [Download the Sunbird plugin](https://github.com/UX-ZERO/live-stats/releases/latest/download/Live-Stats.js)
- **LiveStats-Local.ps1:** [Download the Windows companion helper](https://github.com/UX-ZERO/live-stats/releases/latest/download/LiveStats-Local.ps1)
- **Repository index:** [external.json](https://github.com/UX-ZERO/live-stats/blob/main/external.json)

---
  
*Discord activity, system performance and usage statistics in one local dashboard.*
