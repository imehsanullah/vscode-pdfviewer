/*
 * VS Code integration for the vendored PDF.js generic viewer.
 *
 * This script intentionally loads before viewer.mjs. PDF.js dispatches the
 * `webviewerloaded` event immediately before it initializes the application,
 * which gives us a supported place to configure the viewer without patching
 * the vendored bundle.
 */

const vscode = acquireVsCodeApi();
const configElement = document.getElementById("pdf-preview-config");
const config = JSON.parse(configElement?.getAttribute("data-config") || "{}");

let application;
let serialization = Promise.resolve();
const editorSettingsControls = [];

function asUint8Array(value) {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) {
    return Uint8Array.from(value);
  }
  if (value?.type === "Buffer" && Array.isArray(value.data)) {
    return Uint8Array.from(value.data);
  }
  throw new TypeError("The extension did not provide valid PDF data.");
}

function reportError(error, operation = "viewer") {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[vscode-pdf] ${operation}:`, error);
  vscode.postMessage({ type: "error", operation, message });
}

function captureView() {
  const viewer = application?.pdfViewer;
  const container = application?.appConfig?.mainContainer;
  if (!viewer || !container || !application.pdfDocument) {
    return null;
  }
  return {
    page: viewer.currentPageNumber,
    scale: viewer.currentScaleValue,
    rotation: viewer.pagesRotation,
    scrollMode: viewer.scrollMode,
    spreadMode: viewer.spreadMode,
    scrollLeft: container.scrollLeft,
    scrollTop: container.scrollTop,
  };
}

function restoreView(view) {
  if (!view || !application?.pdfViewer) {
    return;
  }
  const viewer = application.pdfViewer;
  const container = application.appConfig?.mainContainer;
  viewer.pagesRotation = view.rotation;
  viewer.scrollMode = view.scrollMode;
  viewer.spreadMode = view.spreadMode;
  viewer.currentScaleValue = view.scale;
  viewer.currentPageNumber = Math.min(view.page, application.pagesCount || view.page);
  if (container) {
    requestAnimationFrame(() => {
      container.scrollLeft = view.scrollLeft;
      container.scrollTop = view.scrollTop;
    });
  }
}

function waitForEvent(name, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for PDF.js event: ${name}`));
    }, timeout);
    application.eventBus.on(
      name,
      event => {
        clearTimeout(timer);
        resolve(event);
      },
      { once: true }
    );
  });
}

function installDocumentCallbacks() {
  const storage = application?.pdfDocument?.annotationStorage;
  if (!storage || storage.__vscodePdfCallbacksInstalled) {
    return;
  }

  const onSetModified = storage.onSetModified;
  storage.onSetModified = () => {
    onSetModified?.();
    vscode.postMessage({ type: "document-edited" });
  };
  Object.defineProperty(storage, "__vscodePdfCallbacksInstalled", {
    value: true,
  });
}

function setEditorSettingsOpen(control, open) {
  control.panel.classList.toggle("hidden", !open);
  control.settingsButton.classList.toggle("toggled", open);
  control.settingsButton.setAttribute("aria-expanded", String(open));
  control.mainButton.setAttribute("aria-expanded", "false");
}

function createEditorSettingsControl({ containerId, buttonId, panelId, name }) {
  const container = document.getElementById(containerId);
  const mainButton = document.getElementById(buttonId);
  const panel = document.getElementById(panelId);
  if (!container || !mainButton || !panel) {
    return;
  }

  const settingsButton = document.createElement("button");
  settingsButton.type = "button";
  settingsButton.className = "toolbarButton vscodeEditorSettingsButton";
  settingsButton.title = `${name} settings`;
  settingsButton.setAttribute("aria-label", `${name} settings`);
  settingsButton.setAttribute("aria-haspopup", "true");
  settingsButton.setAttribute("aria-controls", panelId);
  settingsButton.setAttribute("aria-expanded", "false");
  container.insertBefore(settingsButton, panel);
  mainButton.removeAttribute("aria-haspopup");
  mainButton.removeAttribute("aria-controls");
  mainButton.setAttribute("aria-expanded", "false");

  const control = { container, mainButton, panel, settingsButton };
  editorSettingsControls.push(control);

  mainButton.addEventListener("click", () => {
    // PDF.js opens the settings panel whenever it activates an editor mode.
    // Closing it in a microtask keeps the mode active without covering the PDF.
    queueMicrotask(() => setEditorSettingsOpen(control, false));
  });
  settingsButton.addEventListener("click", event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const shouldOpen = panel.classList.contains("hidden");
    if (!mainButton.classList.contains("toggled")) {
      mainButton.click();
    }
    queueMicrotask(() => setEditorSettingsOpen(control, shouldOpen));
  });
}

function configureEditorTools() {
  const toolbar = document.getElementById("toolbarViewerRight");
  const overflow = document.getElementById("secondaryToolbarToggle");
  if (!toolbar || !overflow) {
    return;
  }

  for (const id of ["editorHighlight", "editorInk"]) {
    const tool = document.getElementById(id);
    if (!tool) {
      continue;
    }
    toolbar.insertBefore(tool, overflow);
    tool.classList.add("vscodePinnedEditorTool");
    tool.hidden = false;
  }

  createEditorSettingsControl({
    containerId: "editorHighlight",
    buttonId: "editorHighlightButton",
    panelId: "editorHighlightParamsToolbar",
    name: "Highlight",
  });
  createEditorSettingsControl({
    containerId: "editorInk",
    buttonId: "editorInkButton",
    panelId: "editorInkParamsToolbar",
    name: "Draw",
  });

  document.addEventListener(
    "pointerdown",
    event => {
      for (const control of editorSettingsControls) {
        if (!control.container.contains(event.target)) {
          setEditorSettingsOpen(control, false);
        }
      }
    },
    true
  );
}

async function loadDocument(message) {
  if (!application) {
    throw new Error("PDF.js has not initialized yet.");
  }

  const view = message.preserveView ? captureView() : null;
  application.pdfDocument?.annotationStorage.resetModified();

  const documentLoaded = waitForEvent("documentloaded");
  await application.open({
    data: asUint8Array(message.data),
    filename: message.filename || "document.pdf",
  });
  await documentLoaded;

  installDocumentCallbacks();
  restoreView(view);
}

async function serializeDocument(requestId) {
  if (!application?.pdfDocument) {
    throw new Error("No PDF document is loaded.");
  }

  await application.pdfScriptingManager?.dispatchWillSave();
  try {
    const data = await application.pdfDocument.saveDocument();
    vscode.postMessage({
      type: "document-data",
      requestId,
      data,
    });
  } finally {
    await application.pdfScriptingManager?.dispatchDidSave();
  }
}

function requestSerialization(requestId) {
  serialization = serialization
    .catch(() => undefined)
    .then(() => serializeDocument(requestId))
    .catch(error => {
      reportError(error, "serialize");
      vscode.postMessage({
        type: "document-data-error",
        requestId,
        message: error instanceof Error ? error.message : String(error),
      });
    });
}

function configureViewer(source) {
  application = source.PDFViewerApplication;
  const options = source.PDFViewerApplicationOptions;
  const defaults = config.defaults || {};

  options.set("disablePreferences", true);
  options.setAll({
    defaultUrl: "",
    disableHistory: true,
    cMapUrl: config.cMapUrl,
    standardFontDataUrl: config.standardFontDataUrl,
    iccUrl: config.iccUrl,
    wasmUrl: config.wasmUrl,
    workerSrc: config.workerSrc,
    sandboxBundleSrc: config.sandboxBundleSrc,
    imageResourcesPath: config.imageResourcesPath,
    cursorToolOnLoad: defaults.cursor === "hand" ? 1 : 0,
    defaultZoomValue: defaults.scale || "auto",
    sidebarViewOnLoad: defaults.sidebar ? 1 : 0,
    scrollModeOnLoad: { vertical: 0, horizontal: 1, wrapped: 2 }[
      defaults.scrollMode
    ] ?? 0,
    spreadModeOnLoad: { none: 0, odd: 1, even: 2 }[defaults.spreadMode] ?? 0,
    enableHighlightFloatingButton: true,
    supportsDownloading: true,
    supportsPrinting: false,
  });

  configureEditorTools();

  application.initializedPromise
    .then(() => {
      application.eventBus.on("documentloaded", installDocumentCallbacks);
      vscode.postMessage({ type: "ready" });
    })
    .catch(error => reportError(error, "initialize"));
}

document.addEventListener(
  "webviewerloaded",
  event => configureViewer(event.detail.source),
  { once: true }
);

// Route PDF.js's save controls through VS Code so that dirty state, Save As,
// hot exit, and remote file systems all use the CustomEditorProvider contract.
document.addEventListener(
  "click",
  event => {
    if (event.target.closest("#downloadButton, #secondaryDownload")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      vscode.postMessage({ type: "save-request" });
    }
  },
  true
);

window.addEventListener(
  "keydown",
  event => {
    if (!(event.ctrlKey || event.metaKey)) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "p") {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (key === "s") {
      event.preventDefault();
      event.stopImmediatePropagation();
      vscode.postMessage({ type: "save-request" });
    }
  },
  true
);

window.addEventListener("message", event => {
  const message = event.data;
  switch (message?.type) {
    case "load-document":
      loadDocument(message).catch(error => reportError(error, "load"));
      break;
    case "request-document-data":
      requestSerialization(message.requestId);
      break;
    case "mark-saved":
      application?.pdfDocument?.annotationStorage.resetModified();
      break;
  }
});

window.addEventListener("error", event => reportError(event.error || event.message));
window.addEventListener("unhandledrejection", event =>
  reportError(event.reason, "promise")
);
