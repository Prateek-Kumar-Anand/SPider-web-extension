// background.js - SPider service worker

const STORAGE_KEY = "spider_screenshots";
const FOLDER = "saveshots";

// Capture screenshot of the currently active tab
async function captureScreenshot(tab) {
  if (!tab || !tab.id) return null;

  // Avoid capturing chrome:// and extension pages (not allowed by Chrome)
if (
  !tab.url ||
  /^chrome(-extension)?:\/\//.test(tab.url) ||
  /^edge:\/\//.test(tab.url)
) {
    notify("Cannot capture this page", "Internal browser pages can't be screenshotted.");
    return null;
  }

  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: "png"
    });

    const meta = buildMeta(tab);
    const filename = buildFilename(meta);

    // Trigger download into saveshots/ folder
const downloadId = await chrome.downloads.download({
  url: dataUrl,
  filename,
  saveAs: false
});

if (!downloadId) {
  throw new Error("Download failed");
}
    
    const record = { ...meta, filename, downloadId, customName: "" };
    await saveRecord(record);

    notify("Screenshot saved", `${meta.siteName} — ${meta.time}`);
    return record;
  } catch (err) {
    console.error("SPider capture error:", err);
    notify("Capture failed", err.message || "Unknown error");
    return null;
  }
}

function buildMeta(tab) {

  let hostname = "unknown";

  try {
    hostname = new URL(tab.url)
      .hostname
      .replace(/^www\./, "");
  } catch (e) {
    hostname = "unknown";
  }

  const now = new Date();

  return {
    siteName: hostname,
    url: tab.url || "",
    title: tab.title || "",
    time: now.toLocaleString(),
    timestamp: now.getTime(),
    favIconUrl: tab.favIconUrl || ""
  };
}

function buildFilename(meta) {
  const safeSite = meta.siteName.replace(/[^a-z0-9.-]/gi, "_");
  const stamp = new Date(meta.timestamp)
    .toISOString()
    .replace(/[:.]/g, "-");
  return `${FOLDER}/${safeSite}_${stamp}.png`;
}

async function saveRecord(record) {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const list = data[STORAGE_KEY] || [];
  list.unshift(record);

  // Keep only the latest 200 records to avoid bloating storage
  if (list.length > 200) list.length = 200;

  await chrome.storage.local.set({ [STORAGE_KEY]: list });
}

async function getHistory() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  return data[STORAGE_KEY] || [];
}

async function updateRecord(timestamp, patch) {
  const list = await getHistory();
  const idx = list.findIndex((r) => r.timestamp === timestamp);
  if (idx === -1) return null;
  list[idx] = { ...list[idx], ...patch };
  await chrome.storage.local.set({ [STORAGE_KEY]: list });
  return list[idx];
}

function notify(title, message) {
  try {
    chrome.notifications.create({
      type: "basic",
      iconUrl: "icons/icon128.png",
      title,
      message
    });
  } catch (e) {
    console.error(e);
  }
}

// Build a list of files in saveshots/ for the in-popup folder browser.
// Chrome has no "list directory" API, so we use chrome.downloads.search
// filtered to our FOLDER path, plus cross-check against our own records.
async function listSaveshotsFolder() {
  const records = await getHistory();

  let downloadEntries = [];
  try {
downloadEntries = await chrome.downloads.search({
  orderBy: ["-startTime"],
  limit: 500
});

downloadEntries = downloadEntries.filter(
  d => d.filename &&
       d.filename.includes("saveshots/")
);
  } catch (e) {
    // ignore - fall back to records only
  }

  const byDownloadId = new Map(
    downloadEntries.map((d) => [d.id, d])
  );

  const files = records.map((r) => {
    const dl = r.downloadId != null ? byDownloadId.get(r.downloadId) : null;
    return {
      timestamp: r.timestamp,
      downloadId: r.downloadId,
      filename: r.filename,
      displayName: r.customName || r.filename.split("/").pop(),
      siteName: r.siteName,
      time: r.time,
      exists: dl ? dl.exists : null, // null = unknown (entry not found)
      url: r.url,
      favIconUrl: r.favIconUrl
    };
  });

  return files;
}

// Open one specific file from the folder list in the OS file manager.
async function openFolderItem(downloadId) {
  if (downloadId == null) {
    notify("Can't open file", "No download record found for this screenshot.");
    return;
  }
  try {
    await chrome.downloads.show(downloadId);
  } catch (e) {
    notify("Couldn't open file", "The file may have been moved or deleted.");
  }
}

// Open the source website for a record in a new tab
function visitWebsite(url) {
  if (!url) return;
  chrome.tabs.create({ url });
}

// Rename a screenshot's download entry on disk + update record.
// chrome.downloads has no native rename, so we re-download the file
// (from its current data/blob URL) under the new name and remove the old entry.
async function renameScreenshot(timestamp, newName) {
  const list = await getHistory();
  const record = list.find((r) => r.timestamp === timestamp);
  if (!record) return { ok: false, error: "Record not found" };

  const safeName = newName.replace(/[\\/:*?"<>|]/g, "_").trim();
  if (!safeName) return { ok: false, error: "Invalid name" };

  const ext = (record.filename.split(".").pop() || "png").toLowerCase();
  const newFilename = `${FOLDER}/${safeName}.${ext}`;

  try {
    let downloadItem = null;
    if (record.downloadId != null) {
      const results = await chrome.downloads.search({ id: record.downloadId });
      downloadItem = results?.[0] || null;
    }

    if (!downloadItem || !downloadItem.exists) {
      // No download entry (or file missing on disk) - cosmetic rename only
      const updated = await updateRecord(timestamp, { customName: safeName });
      return { ok: true, cosmeticOnly: true, customName: safeName, record: updated };
    }

    const fileUrl = downloadItem.url; // data: URLs persist and can be re-downloaded

    if (!fileUrl.startsWith("data:")) {
      // Can't refetch a blob/file URL after the fact - cosmetic rename only
      const updated = await updateRecord(timestamp, { customName: safeName });
      return { ok: true, cosmeticOnly: true, customName: safeName, record: updated };
    }

    const downloadId = await chrome.downloads.download({
      url: fileUrl,
      filename: newFilename,
      saveAs: false
    });

    // Remove old download entry & file
    try {
      await chrome.downloads.removeFile(record.downloadId);
    } catch (e) {}
    try {
      await chrome.downloads.erase({ id: record.downloadId });
    } catch (e) {}

    const updated = await updateRecord(timestamp, {
      filename: newFilename,
      downloadId,
      customName: safeName
    });

    return { ok: true, record: updated };
  } catch (err) {
    console.error("Rename error:", err);
    const updated = await updateRecord(timestamp, { customName: safeName });
    return { ok: true, cosmeticOnly: true, customName: safeName, record: updated };
  }
}

// Toolbar icon click -> capture (popup also opens automatically since
// default_popup is set; this listener is harmless if popup intercepts it)
chrome.action.onClicked?.addListener(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  captureScreenshot(tab);
});

// Keyboard shortcut
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "take-screenshot") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    captureScreenshot(tab);
  }
});

// Message router
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
case "CAPTURE_SCREENSHOT":

  console.log("Capture request received");

  chrome.tabs.query(
    { active: true, currentWindow: true },
    ([tab]) => {

      console.log("Active tab:", tab);

      captureScreenshot(tab)
        .then((record) => {

          console.log("Capture success", record);

          sendResponse({
            ok: !!record,
            record
          });
        })
        .catch((err) => {

          console.error(err);

          sendResponse({
            ok: false,
            error: err.message
          });
        });
    }
  );

  return true;

    case "CLEAR_HISTORY":
      chrome.storage.local.set({ [STORAGE_KEY]: [] }).then(() => sendResponse({ ok: true }));
      return true;

    case "DELETE_RECORD":
      getHistory().then(async (list) => {
        const record = list.find((r) => r.timestamp === message.timestamp);
        if (record?.downloadId != null) {
          try {
            await chrome.downloads.removeFile(record.downloadId);
          } catch (e) {}
          try {
            await chrome.downloads.erase({ id: record.downloadId });
          } catch (e) {}
        }
        const updated = list.filter((r) => r.timestamp !== message.timestamp);
        chrome.storage.local.set({ [STORAGE_KEY]: updated }).then(() => {
          sendResponse({ ok: true, history: updated });
        });
      });
      return true;

    case "LIST_FOLDER":
      listSaveshotsFolder().then((files) => sendResponse({ ok: true, files }));
      return true;

    case "OPEN_FOLDER_ITEM":
      openFolderItem(message.downloadId).then(() => sendResponse({ ok: true }));
      return true;

    case "OPEN_FILE":
      if (message.downloadId != null) {
        chrome.downloads.show(message.downloadId);
      }
      sendResponse({ ok: true });
      return false;

    case "VISIT_WEBSITE":
      visitWebsite(message.url);
      sendResponse({ ok: true });
      return false;

    case "RENAME_RECORD":
      renameScreenshot(message.timestamp, message.newName).then((result) =>
        sendResponse(result)
      );
      return true;

    // BUG FIX: GET_HISTORY case was completely missing from the router.
    // loadHistory() in popup.js sends this message on every load and after
    // every capture, but the background fell through to `default` and returned
    // { ok: false, error: "Unknown message type" }, so the history list never
    // populated — even after a successful screenshot.
    case "GET_HISTORY":
      getHistory().then((list) => sendResponse({ ok: true, history: list }));
      return true;

    case "GET_RECORD":
      getHistory().then((list) => {
        const record = list.find((r) => r.timestamp === message.timestamp);
        sendResponse({ record });
      });
      return true;

    default:
      sendResponse({ ok: false, error: "Unknown message type" });
      return false;
  }
});
