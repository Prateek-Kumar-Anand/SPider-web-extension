<div align="center">

<img src="icons/icon128.png" width="96" height="96" alt="SPider logo" />

# SPider

**A lightweight Chrome extension that captures, organizes, and manages website screenshots — all from your toolbar.**

</div>

---

## ✨ Overview

SPider lets you instantly capture a screenshot of any tab, automatically saving it to a dedicated `saveshots/` folder along with useful metadata — site name, page title, URL, and timestamp. A built-in popup interface lets you browse your capture history, view details, rename files, revisit the original site, and explore everything saved on disk.

## 🚀 Features

| Feature | Description |
|---|---|
| 📸 **One-click capture** | Capture the visible area of the current tab instantly |
| ⌨️ **Keyboard shortcut** | `Ctrl+Shift+S` (`Cmd+Shift+S` on Mac) for quick captures |
| 🗂️ **Organized storage** | All screenshots saved to `Downloads/saveshots/` |
| 🕒 **Automatic metadata** | Site name, page title, URL, and capture time logged for every shot |
| 📜 **History panel** | Scrollable log of recent captures with favicons and timestamps |
| ℹ️ **Details view** | Inspect full metadata for any screenshot in one click |
| ✏️ **Rename files** | Rename saved screenshots directly from the popup |
| 🔗 **Revisit site** | Jump back to the original webpage from any history entry |
| 📁 **Folder browser** | View everything inside `saveshots/` and open any file in your system file manager |
| 🔔 **Notifications** | Desktop confirmation when a screenshot is saved |

## 📦 Installation

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `SPider` folder.
5. Pin the extension to your toolbar for quick access.

## 🖱️ Usage

### Capturing a screenshot
- Click the **SPider** toolbar icon, then **📸 Capture**, **or**
- Press **`Ctrl+Shift+S`** (`Cmd+Shift+S` on Mac) on any tab.

The screenshot is saved to `Downloads/saveshots/` and a notification confirms the save.

### Viewing history
Open the popup to see a list of recent captures. Each entry shows the site name, capture time, and favicon.

### Inspecting details
Click any history entry (or the **ℹ️** icon) to open the details modal:

- Site name & page title
- Full URL (click to revisit)
- Capture timestamp
- File path

From here you can also **rename** the file or **open** it directly.

### Browsing saved files
Click **📁 Folder** to switch to the folder browser, which lists every screenshot currently saved in `saveshots/`. Click any item to reveal it in your system's file manager.

## 🗃️ File Structure

```
SPider/
├── manifest.json     # Extension configuration (MV3)
├── background.js     # Service worker — capture, storage, file ops
├── popup.html        # Popup UI structure
├── popup.css         # Popup styling
├── popup.js          # Popup logic & interactivity
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

## 🔐 Permissions

| Permission | Why it's needed |
|---|---|
| `activeTab` | Capture the currently active tab |
| `downloads` | Save screenshots and manage files in `saveshots/` |
| `storage` | Persist capture history and metadata locally |
| `tabs` | Read tab info (URL, title, favicon) for metadata |
| `notifications` | Show save confirmations |
| `<all_urls>` | Allow screenshot capture on any website |

All data stays local — SPider does not send anything to external servers.

## ⚠️ Known Limitations

- Captures only the **visible viewport**, not the full scrollable page (a Chrome platform restriction).
- Cannot capture internal `chrome://` pages.
- "Open folder" relies on Chrome's download API, which opens the file manager focused on a specific file rather than an arbitrary folder.
- Renaming requires the original image data to still be accessible; otherwise the rename is cosmetic (display name only).

## 📄 License

Free to use, modify, and distribute.

---

<div align="center">
<sub>Built with 🕸️ for effortless screenshot organization.</sub>
</div>
