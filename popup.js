// popup.js

const captureBtn      = document.getElementById("captureBtn");
const folderBtn       = document.getElementById("folderBtn");
const clearBtn        = document.getElementById("clearBtn");
const historyList     = document.getElementById("historyList");

const mainView        = document.getElementById("mainView");
const folderView      = document.getElementById("folderView");
const folderBack      = document.getElementById("folderBack");
const folderList      = document.getElementById("folderList");
const folderCount     = document.getElementById("folderCount");

const overlay         = document.getElementById("overlay");
const modalClose      = document.getElementById("modalClose");
const detailSite      = document.getElementById("detailSite");
const detailPageTitle = document.getElementById("detailPageTitle");
const detailUrl       = document.getElementById("detailUrl");
const detailTime      = document.getElementById("detailTime");
const detailFile      = document.getElementById("detailFile");
const renameInput     = document.getElementById("renameInput");
const renameBtn       = document.getElementById("renameBtn");
const renameStatus    = document.getElementById("renameStatus");
const visitBtn        = document.getElementById("visitBtn");
const openFileBtn     = document.getElementById("openFileBtn");

let activeRecord = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// BUG FIX (timeAgo returns negative strings):
// If a record's timestamp is in the future (clock skew, DST change, or a
// system clock correction after capture), diff is negative. Math.floor of a
// negative number produces values like -1, which rendered as "-1m ago".
// Fix: clamp diff to 0 so the minimum display is "just now".
function timeAgo(timestamp) {
  const diff = Math.max(0, Date.now() - timestamp);
  const mins = Math.floor(diff / 60000);
  if (mins < 1)  return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)  return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function displayName(item) {
  if (item.customName) return item.customName;
  // split on '/' (background always stores forward slashes after normalisation)
  return item.filename.split("/").pop().replace(/\.[a-z0-9]+$/i, "");
}

// ---------------------------------------------------------------------------
// History rendering
// ---------------------------------------------------------------------------

function renderHistory(history) {
  historyList.innerHTML = "";

  if (!history || history.length === 0) {
    historyList.innerHTML = '<li class="empty">No screenshots yet.</li>';
    return;
  }

  for (const item of history) {
    const li = document.createElement("li");
    li.className = "history-item";

    const fav = document.createElement("img");
    fav.className = "favicon";
    fav.src = item.favIconUrl || "icons/icon16.png";
    fav.onerror = () => (fav.src = "icons/icon16.png");

    const info = document.createElement("div");
    info.className = "info";
    info.title = "Click for details";

    const site = document.createElement("div");
    site.className = "site";
    site.textContent = item.customName
      ? `${item.customName} — ${item.siteName}`
      : item.siteName;

    const time = document.createElement("div");
    time.className = "time";
    time.textContent = `${item.time} • ${timeAgo(item.timestamp)}`;

    info.appendChild(site);
    info.appendChild(time);
    info.addEventListener("click", () => openDetails(item));

    const actions = document.createElement("div");
    actions.className = "item-actions";

    const visitItemBtn = document.createElement("button");
    visitItemBtn.className = "icon-btn";
    visitItemBtn.title = "Visit website";
    visitItemBtn.textContent = "🔗";
    visitItemBtn.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "VISIT_WEBSITE", url: item.url });
    });

    const detailsItemBtn = document.createElement("button");
    detailsItemBtn.className = "icon-btn";
    detailsItemBtn.title = "Details & rename";
    detailsItemBtn.textContent = "ℹ️";
    detailsItemBtn.addEventListener("click", () => openDetails(item));

    const delBtn = document.createElement("button");
    delBtn.className = "icon-btn danger";
    delBtn.title = "Remove from history";
    delBtn.textContent = "✕";
    delBtn.addEventListener("click", () => {
      chrome.runtime.sendMessage(
        { type: "DELETE_RECORD", timestamp: item.timestamp },
        (res) => renderHistory(res?.history || [])
      );
    });

    actions.appendChild(visitItemBtn);
    actions.appendChild(detailsItemBtn);
    actions.appendChild(delBtn);

    li.appendChild(fav);
    li.appendChild(info);
    li.appendChild(actions);
    historyList.appendChild(li);
  }
}

function loadHistory() {
  chrome.runtime.sendMessage({ type: "GET_HISTORY" }, (res) => {
    renderHistory(res?.history || []);
  });
}

// ---------------------------------------------------------------------------
// Details modal
// ---------------------------------------------------------------------------

function openDetails(item) {
  activeRecord = item;

  detailSite.textContent       = item.siteName;
  detailPageTitle.textContent  = item.title || "(no title)";
  detailUrl.textContent        = item.url;
  detailTime.textContent       = item.time;
  detailFile.textContent       = item.filename;

  renameInput.value       = displayName(item);
  renameStatus.textContent = "";

  overlay.classList.remove("hidden");
}

function closeDetails() {
  overlay.classList.add("hidden");
  activeRecord = null;
}

// ---------------------------------------------------------------------------
// Capture button
//
// BUG FIX (Capture button stuck after runtime.lastError):
// Previously the runtime.lastError branch called alert() then returned early,
// leaving captureBtn.disabled = true and its text as "Capturing..." forever.
// The user had to close and reopen the popup to get a working button back.
// Fix: reset the button state BEFORE the early return on every error path.
// ---------------------------------------------------------------------------

function resetCaptureBtn() {
  captureBtn.disabled = false;
  captureBtn.textContent = "📸 Capture";
}

captureBtn.addEventListener("click", () => {
  captureBtn.disabled = true;
  captureBtn.textContent = "Capturing...";

  chrome.runtime.sendMessage({ type: "CAPTURE_SCREENSHOT" }, (res) => {
    if (chrome.runtime.lastError) {
      resetCaptureBtn();                          // ← was missing; btn stayed stuck
      alert(chrome.runtime.lastError.message);
      return;
    }

    resetCaptureBtn();

    if (!res || !res.ok) {
      alert("Screenshot capture failed");
      return;
    }

    loadHistory();
  });
});

// ---------------------------------------------------------------------------
// Folder view
// ---------------------------------------------------------------------------

function showFolderView() {
  mainView.classList.add("hidden");
  folderView.classList.remove("hidden");
  loadFolder();
}

function showMainView() {
  folderView.classList.add("hidden");
  mainView.classList.remove("hidden");
}

function renderFolder(files) {
  folderList.innerHTML = "";
  folderCount.textContent = files.length
    ? `${files.length} file${files.length === 1 ? "" : "s"}`
    : "";

  if (!files || files.length === 0) {
    folderList.innerHTML = '<li class="empty">Folder is empty.</li>';
    return;
  }

  for (const file of files) {
    const li = document.createElement("li");
    li.className = "folder-item";
    li.title = "Click to open this file's location";

    const icon = document.createElement("span");
    icon.className = "file-icon";
    icon.textContent = "🖼️";

    const info = document.createElement("div");
    info.className = "info";

    const name = document.createElement("div");
    name.className = "name";
    name.textContent = file.displayName;

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${file.siteName} • ${file.time}`;

    info.appendChild(name);
    info.appendChild(meta);

    li.appendChild(icon);
    li.appendChild(info);

    if (file.exists === false) {
      const badge = document.createElement("span");
      badge.className = "status-badge missing";
      badge.textContent = "missing";
      li.appendChild(badge);
    }

    li.addEventListener("click", () => {
      chrome.runtime.sendMessage({
        type: "OPEN_FOLDER_ITEM",
        downloadId: file.downloadId
      });
    });

    folderList.appendChild(li);
  }
}

function loadFolder() {
  folderList.innerHTML = '<li class="empty">Loading…</li>';
  chrome.runtime.sendMessage({ type: "LIST_FOLDER" }, (res) => {
    renderFolder(res?.files || []);
  });
}

// ---------------------------------------------------------------------------
// Button wiring
// ---------------------------------------------------------------------------

folderBtn.addEventListener("click", showFolderView);
folderBack.addEventListener("click", showMainView);

clearBtn.addEventListener("click", () => {
  if (!confirm("Delete all screenshots and their files from disk?")) return;
  chrome.runtime.sendMessage({ type: "CLEAR_HISTORY" }, () => {
    renderHistory([]);
  });
});

modalClose.addEventListener("click", closeDetails);
overlay.addEventListener("click", (e) => {
  if (e.target === overlay) closeDetails();
});

detailUrl.addEventListener("click", () => {
  if (activeRecord) {
    chrome.runtime.sendMessage({ type: "VISIT_WEBSITE", url: activeRecord.url });
  }
});

visitBtn.addEventListener("click", () => {
  if (activeRecord) {
    chrome.runtime.sendMessage({ type: "VISIT_WEBSITE", url: activeRecord.url });
  }
});

openFileBtn.addEventListener("click", () => {
  if (activeRecord) {
    chrome.runtime.sendMessage({
      type: "OPEN_FILE",
      downloadId: activeRecord.downloadId
    });
  }
});

renameBtn.addEventListener("click", () => {
  if (!activeRecord) return;
  const newName = renameInput.value.trim();
  if (!newName) {
    renameStatus.textContent = "Enter a name first.";
    return;
  }

  renameBtn.disabled = true;
  renameStatus.textContent = "Renaming...";

  chrome.runtime.sendMessage(
    { type: "RENAME_RECORD", timestamp: activeRecord.timestamp, newName },
    (res) => {
      renameBtn.disabled = false;

      if (!res?.ok) {
        renameStatus.textContent = "Rename failed.";
        return;
      }

      if (res.record) activeRecord = res.record;

      renameStatus.textContent = res.cosmeticOnly
        ? "Renamed (display name only — file unchanged on disk)."
        : "Renamed successfully.";

      detailFile.textContent = activeRecord.filename;
      loadHistory();
    }
  );
});

renameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") renameBtn.click();
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

loadHistory();
