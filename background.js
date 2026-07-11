// background.js - SPider service worker

const STORAGE_KEY = "spider_screenshots";
const FOLDER = "saveshots";

// ---------------------------------------------------------------------------
// Storage write queue — serialize all mutations to prevent race conditions.
//
// BUG FIX (Race Condition in Storage Mutations):
// chrome.storage.local has no transactions. Every read-modify-write function
// (saveRecord, updateRecord, DELETE_RECORD, clearAllHistory) did:
//   1. get()  → reads current list
//   2. mutate in memory
//   3. set()  → writes back
// Two concurrent captures both completed step 1 before either reached step 3,
// so the second write silently overwrote the first — one record was lost every
// time two screenshots were taken rapidly (e.g. keyboard shortcut + button).
// Fix: funnel every mutation through a promise chain so they execute serially.
// ---------------------------------------------------------------------------

let _writeQueue = Promise.resolve();

function enqueueWrite(fn) {
  _writeQueue = _writeQueue.then(fn).catch((err) => {
    // Log but don't break the queue — next mutation must still run.
    console.error("SPider storage write error:", err);
  });
  return _writeQueue;
}

// ---------------------------------------------------------------------------
// Screenshot capture
// ---------------------------------------------------------------------------

async function captureScreenshot() {
  // Query from the background so we capture the real page tab, not the popup.
  // lastFocusedWindow avoids the popup stealing "currentWindow".
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });

  if (!tab || !tab.id) {
    notify("Capture failed", "No active tab found.");
    return null;
  }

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
    const requestedFilename = buildFilename(meta);

    const downloadId = await chrome.downloads.download({
      url: dataUrl,
      filename: requestedFilename,
      saveAs: false
    });

    if (!downloadId) {
      throw new Error("Download failed — no downloadId returned");
    }

    // BUG FIX (Filename Desync on Same-Millisecond Concurrent Captures):
    // Two captures landing in the same millisecond both request the SAME
    // filename. Chrome resolves that collision itself by appending " (1)"
    // etc. to whichever one loses the race — independently of our own
    // timestamp-bump logic in saveRecord(). We used to trust
    // `requestedFilename` as-is, so the record for the renamed file pointed
    // at a filename that didn't exist on disk (rename/open would then fail).
    // Fix: read back the filename Chrome actually assigned, the same way
    // renameScreenshot() already does, and store that instead.
    let filename = requestedFilename;
    try {
      const [item] = await chrome.downloads.search({ id: downloadId });
      if (item?.filename) {
        const normalised = item.filename.replace(/\\/g, "/");
        const idx = normalised.indexOf(`${FOLDER}/`);
        filename = idx !== -1 ? normalised.slice(idx) : normalised;
      }
    } catch (_) {
      // fall back to requestedFilename if the lookup fails
    }

    const record = { ...meta, filename, downloadId, customName: "" };
    // BUG FIX (Stale Timestamp Returned to Caller):
    // saveRecord() may bump record.timestamp to dedupe against an existing
    // entry (see collision handling below), but this call was discarding
    // that return value and sending the ORIGINAL (pre-bump) record back to
    // whoever called CAPTURE_SCREENSHOT. That record's timestamp then didn't
    // match the one actually stored, so any caller acting on it immediately
    // (open/rename/delete) would look up a timestamp that doesn't exist.
    // Fix: use the saved record (post-bump) as the source of truth.
    const saved = await saveRecord(record);

    notify("Screenshot saved", `${meta.siteName} — ${meta.time}`);
    return saved;
  } catch (err) {
    console.error("SPider capture error:", err);
    notify("Capture failed", err.message || "Unknown error");
    return null;
  }
}

function buildMeta(tab) {
  let hostname = "unknown";
  try {
    hostname = new URL(tab.url).hostname.replace(/^www\./, "");
  } catch (e) {
    hostname = "unknown";
  }

  const now = new Date();

  // BUG FIX (Timestamp Collision):
  // Two captures in the same millisecond share the same timestamp, which is
  // the primary key used everywhere (findIndex, filter, find). The second
  // capture's record silently shadows or overwrites the first.
  // Fix: if the most-recently-saved record has the same ms timestamp, bump by 1ms.
  // We read synchronously from the already-resolved queue tail, but since
  // buildMeta is called before saveRecord the collision window is within the
  // same JS task — a +1ms nudge is sufficient and imperceptible to users.
  const baseTs = now.getTime();

  return {
    siteName: hostname,
    url: tab.url || "",
    title: tab.title || "",
    time: now.toLocaleString(),
    _baseTimestamp: baseTs,   // used by saveRecord to deduplicate
    timestamp: baseTs,        // may be bumped by saveRecord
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

// ---------------------------------------------------------------------------
// Storage helpers
// ---------------------------------------------------------------------------

async function getHistory() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  return data[STORAGE_KEY] || [];
}

async function saveRecord(record) {
  return enqueueWrite(async () => {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const list = data[STORAGE_KEY] || [];

    // BUG FIX (Timestamp Collision) continued:
    // Bump timestamp by 1ms for as long as it collides with an existing
    // record's timestamp (it's used as the primary key everywhere).
    // NOTE: this must NOT rebuild record.filename from the bumped timestamp
    // anymore — record.filename now reflects whatever Chrome actually named
    // the file on disk (resolved in captureScreenshot via downloads.search),
    // which has nothing to do with our own timestamp bump.
    let ts = record.timestamp;
    while (list.some((r) => r.timestamp === ts)) {
      ts += 1;
    }
    record = { ...record, timestamp: ts };
    delete record._baseTimestamp;

    list.unshift(record);

    // BUG FIX (Array Truncation Leaves Orphaned Files):
    // list.length = 200 discarded records without removing their files.
    if (list.length > 200) {
      const overflow = list.splice(200);
      for (const old of overflow) {
        if (old.downloadId != null) {
          try { await chrome.downloads.removeFile(old.downloadId); } catch (_) {}
          try { await chrome.downloads.erase({ id: old.downloadId }); } catch (_) {}
        }
      }
    }

    await chrome.storage.local.set({ [STORAGE_KEY]: list });
    return record;
  });
}

async function updateRecord(timestamp, patch) {
  return enqueueWrite(async () => {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const list = data[STORAGE_KEY] || [];
    const idx = list.findIndex((r) => r.timestamp === timestamp);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], ...patch };
    await chrome.storage.local.set({ [STORAGE_KEY]: list });
    return list[idx];
  });
}

// ---------------------------------------------------------------------------
// Notifications
//
// BUG FIX (Notification Toast Stacking):
// chrome.notifications.create() without an ID generates a new notification
// each call. Rapid captures (keyboard shortcut + button, or held shortcut)
// stacked an unbounded number of toasts. Fix: use a fixed ID so Chrome
// replaces the previous notification instead of stacking a new one.
// ---------------------------------------------------------------------------

const NOTIF_ID = "spider_notif";

function notify(title, message) {
  try {
    chrome.notifications.create(NOTIF_ID, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title,
      message
    });
  } catch (e) {
    console.error(e);
  }
}

// ---------------------------------------------------------------------------
// Folder listing
//
// BUG FIX (Windows Compatibility — backslash path separators):
// Normalise path separators before the includes() check.
//
// BUG FIX (downloads.search limit too loose):
// Querying 500 total downloads on a heavy-use machine may not return all
// SPider entries (Chrome returns the 500 most recent overall downloads, not
// the 500 most recent saveshots). Fix: pass filenameContains so Chrome
// filters server-side, then cap at a generous per-folder limit.
// ---------------------------------------------------------------------------

async function listSaveshotsFolder() {
  const records = await getHistory();

  let downloadEntries = [];
  try {
    downloadEntries = await chrome.downloads.search({
      filenameContains: FOLDER,   // server-side filter — much more efficient
      orderBy: ["-startTime"],
      limit: 1000                 // enough for any realistic saveshots collection
    });

    // Still normalise separators for Windows safety
    downloadEntries = downloadEntries.filter(
      (d) => d.filename &&
              d.filename.replace(/\\/g, "/").includes(`${FOLDER}/`)
    );
  } catch (e) {
    // ignore — fall back to records only
  }

  const byDownloadId = new Map(downloadEntries.map((d) => [d.id, d]));

  const files = records.map((r) => {
    const dl = r.downloadId != null ? byDownloadId.get(r.downloadId) : null;
    return {
      timestamp:   r.timestamp,
      downloadId:  r.downloadId,
      filename:    r.filename,
      displayName: r.customName || r.filename.split("/").pop(),
      siteName:    r.siteName,
      time:        r.time,
      exists:      dl ? dl.exists : null,
      url:         r.url,
      favIconUrl:  r.favIconUrl
    };
  });

  return files;
}

// ---------------------------------------------------------------------------
// Open / visit helpers
// ---------------------------------------------------------------------------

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

function visitWebsite(url) {
  if (!url) return;
  chrome.tabs.create({ url });
}

// ---------------------------------------------------------------------------
// Rename
//
// BUG FIX (Extension Extraction Breaks on No-Dot Filenames):
// record.filename.split('.').pop() on 'saveshots/myfile' (no extension)
// returns the entire string 'saveshots/myfile', producing a rename path of
// 'saveshots/newname.saveshots/myfile' — an invalid path Chrome rejects.
// Fix: find the last dot that appears after the last slash; if none, default to 'png'.
//
// BUG FIX (Storage De-sync on Renaming Collisions):
// Read back the real on-disk filename Chrome assigned after the download,
// since Chrome may append " (1)" etc. to avoid overwriting existing files.
// ---------------------------------------------------------------------------

function extractExtension(filename) {
  const base = filename.split("/").pop();       // strip folder
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx < 1) return "png";                // no dot, or dot at position 0 (hidden file)
  return base.slice(dotIdx + 1).toLowerCase() || "png";
}

async function renameScreenshot(timestamp, newName) {
  const list = await getHistory();
  const record = list.find((r) => r.timestamp === timestamp);
  if (!record) return { ok: false, error: "Record not found" };

  const safeName = newName.replace(/[\\/:*?"<>|]/g, "_").trim();
  if (!safeName) return { ok: false, error: "Invalid name" };

  const ext = extractExtension(record.filename);
  const requestedFilename = `${FOLDER}/${safeName}.${ext}`;

  try {
    let downloadItem = null;
    if (record.downloadId != null) {
      const results = await chrome.downloads.search({ id: record.downloadId });
      downloadItem = results?.[0] || null;
    }

    if (!downloadItem || !downloadItem.exists) {
      const updated = await updateRecord(timestamp, { customName: safeName });
      return { ok: true, cosmeticOnly: true, customName: safeName, record: updated };
    }

    const fileUrl = downloadItem.url;

    if (!fileUrl.startsWith("data:")) {
      const updated = await updateRecord(timestamp, { customName: safeName });
      return { ok: true, cosmeticOnly: true, customName: safeName, record: updated };
    }

    const newDownloadId = await chrome.downloads.download({
      url: fileUrl,
      filename: requestedFilename,
      saveAs: false
    });

    // Read back actual filename (may differ due to Chrome collision resolution)
    let actualFilename = requestedFilename;
    try {
      const [newItem] = await chrome.downloads.search({ id: newDownloadId });
      if (newItem?.filename) {
        actualFilename = newItem.filename.replace(/\\/g, "/");
      }
    } catch (_) {}

    try { await chrome.downloads.removeFile(record.downloadId); } catch (_) {}
    try { await chrome.downloads.erase({ id: record.downloadId }); } catch (_) {}

    const updated = await updateRecord(timestamp, {
      filename:   actualFilename,
      downloadId: newDownloadId,
      customName: safeName
    });

    return { ok: true, record: updated };
  } catch (err) {
    console.error("Rename error:", err);
    const updated = await updateRecord(timestamp, { customName: safeName });
    return { ok: true, cosmeticOnly: true, customName: safeName, record: updated };
  }
}

// ---------------------------------------------------------------------------
// Clear history
//
// BUG FIX ("Clear All" Causes Silent Disk Bloat):
// Previously only zeroed the storage array; now removes each file from disk.
// ---------------------------------------------------------------------------

async function clearAllHistory() {
  return enqueueWrite(async () => {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const list = data[STORAGE_KEY] || [];
    for (const record of list) {
      if (record.downloadId != null) {
        try { await chrome.downloads.removeFile(record.downloadId); } catch (_) {}
        try { await chrome.downloads.erase({ id: record.downloadId }); } catch (_) {}
      }
    }
    await chrome.storage.local.set({ [STORAGE_KEY]: [] });
  });
}

// ---------------------------------------------------------------------------
// Toolbar / keyboard triggers
// ---------------------------------------------------------------------------

chrome.action.onClicked?.addListener(() => {
  captureScreenshot();
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "take-screenshot") {
    captureScreenshot();
  }
});

// ---------------------------------------------------------------------------
// Message router
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message.type) {

    case "CAPTURE_SCREENSHOT":
      captureScreenshot()
        .then((record) => sendResponse({ ok: !!record, record }))
        .catch((err)   => sendResponse({ ok: false, error: err.message }));
      return true;

    case "GET_HISTORY":
      getHistory().then((list) => sendResponse({ ok: true, history: list }));
      return true;

    case "CLEAR_HISTORY":
      clearAllHistory().then(() => sendResponse({ ok: true }));
      return true;

    case "DELETE_RECORD":
      // BUG FIX (Race Condition): enqueue this mutation so it doesn't interleave
      // with concurrent saves or other deletes.
      enqueueWrite(async () => {
        const data = await chrome.storage.local.get(STORAGE_KEY);
        const list = data[STORAGE_KEY] || [];
        const record = list.find((r) => r.timestamp === message.timestamp);
        if (record?.downloadId != null) {
          try { await chrome.downloads.removeFile(record.downloadId); } catch (_) {}
          try { await chrome.downloads.erase({ id: record.downloadId }); } catch (_) {}
        }
        const updated = list.filter((r) => r.timestamp !== message.timestamp);
        await chrome.storage.local.set({ [STORAGE_KEY]: updated });
        return updated;
      }).then((updated) => sendResponse({ ok: true, history: updated || [] }));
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
      renameScreenshot(message.timestamp, message.newName)
        .then((result) => sendResponse(result));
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
