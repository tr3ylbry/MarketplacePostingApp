/* global document, window, navigator, URL, Image, MessageChannel */
import { MAX_FILES, MAX_TOTAL_BYTES, inspectPhotos, packPhotos } from "./packet.mjs";

const byId = id => document.getElementById(id);
const controls = byId("controls");
const label = byId("label");
const photos = byId("photos");
const download = byId("download");
const share = byId("share");
const undoArea = byId("undo");
const localPair = document.documentElement.hasAttribute("data-local-pair");
const toMac = byId("toMac");
const entries = [];
let pack;
let busy = false;
let pairKey;
let delivery;
let pairing = localPair;

if (localPair) {
  pair().catch(unpair).finally(() => {
    pairing = false;
    update();
  });
}

// Only the dedicated HTTPS receiver marks its copy of the page for pairing.
// Never follow redirects, include cookies, or turn an uncertain send into a retry.
function postToMac(secret, file) {
  const headers = { Authorization: "Bearer " + secret };
  if (file) {
    headers["Content-Type"] = "application/octet-stream";
    headers["X-Capture-Id"] = window.crypto.randomUUID();
  }
  return window.fetch(file ? "/send" : "/pair", {
    method: "POST", headers, body: file, credentials: "omit", mode: "same-origin",
    // Some browsers suppress Origin with a blank referrer. Allow only the bare
    // local origin, on requests back to the receiver. Never send the pairing URL.
    cache: "no-store", referrer: "/", referrerPolicy: "same-origin", redirect: "error",
    signal: window.AbortSignal.timeout(file ? 120000 : 15000),
  });
}

function unpair() {
  pairKey = undefined;
  byId("availability").textContent = "Not paired";
  byId("intro").textContent = "Scan a fresh QR code on your Mac, or make a photo pack for AirDrop or Files.";
}

async function pair() {
  const fragment = window.location.hash;
  window.history.replaceState(null, "", window.location.pathname);
  byId("availability").textContent = "Pairing…";
  byId("privacy").textContent = "Photos stay here until you send or share them. Keep a copy before leaving.";
  byId("reminder").textContent = "No autosave. Original photos can include location data.";
  if (window.location.protocol !== "https:" || !/^#pair=[A-Za-z0-9_-]{43}$/.test(fragment)) return unpair();
  const response = await postToMac(fragment.slice(6));
  if (response.status !== 200) return unpair();
  const { key } = await response.json();
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(key)) return unpair();
  pairKey = key;
  byId("availability").textContent = "Paired with Mac";
}

async function sendToMac(file) {
  toMac.textContent = "Sending…";
  message("Sending to Mac…");
  try {
    const response = await postToMac(pairKey, file);
    if (response.status === 201 && (await response.json()).received === true) {
      return { received: true, note: "Waiting for review in the temporary Phone inbox. No listing has been saved or posted. Keep a copy of your photos." };
    }
    if (response.status === 401 || response.status === 410) {
      unpair();
      return { note: "Pairing expired. Save this pack before scanning a new QR code." };
    }
    if (response.status === 413) return { note: "The pack is too large or the Mac’s inbox is full. Use AirDrop or Files." };
    if (response.status === 409) return { note: "Your Mac is busy or already has this pack. Check there before transferring it manually." };
  } catch {
    // A lost response doesn't tell us whether the Mac received the photos.
  }
  return { note: "Couldn’t confirm delivery. Check your Mac before using AirDrop or Files." };
}

function message(text = "", error = false) {
  byId("message").textContent = error ? "" : text;
  byId("error").textContent = error ? text : "";
  if (error) byId("error").scrollIntoView({ block: "nearest" });
}

function update() {
  const remaining = MAX_TOTAL_BYTES - entries.reduce((sum, entry) => sum + entry.file.size, 0);
  const full = entries.length === MAX_FILES || remaining === 0;
  for (const input of [byId("camera"), byId("library")]) input.disabled = full;
  controls.disabled = busy;
  const capacity = remaining < 1048576 / 10 ? "<0.1" : Math.floor(remaining * 10 / 1048576) / 10;
  byId("capacity").textContent = full ? "Pack full. Remove a photo to add another. " :
    entries.length ? capacity + " MiB left. " : "";
  byId("guide").hidden = entries.length > 0;
  byId("pack").disabled = busy || !entries.length || !label.value.trim();
  if (pairKey) byId("intro").textContent = delivery
    ? "Check your Mac before transferring this item by AirDrop or Files."
    : "Keep the Phone inbox open on your Mac. For AirDrop or Files, create a photo pack.";
  toMac.hidden = (!pairing && !pairKey) || !!delivery;
  toMac.disabled = !pairKey || toMac.hidden || byId("pack").disabled;
  if (!busy) toMac.textContent = "Send to Mac";
  byId("pack").classList.toggle("primary", toMac.hidden);
  byId("pack").textContent = entries.length
    ? "Create photo pack (" + entries.length + " of " + MAX_FILES + ")"
    : "Create photo pack";
}

function action(text, name, run) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.setAttribute("aria-label", name);
  button.addEventListener("click", run);
  return button;
}

function render() {
  photos.replaceChildren();
  entries.forEach(({ thumbnail, file }, index) => {
    const position = index + 1;
    const row = document.createElement("li");
    const info = document.createElement("div");
    const title = document.createElement("b");
    title.textContent = index ? "Photo " + position : "Cover";
    const size = document.createElement("small");
    size.textContent = (file.size / 1048576).toFixed(1) + " MiB";
    info.append(title, size);
    const buttons = document.createElement("div");
    if (index) buttons.append(action("Cover", "Make photo " + position + " cover", () => {
      entries.unshift(...entries.splice(index, 1));
      render();
      photos.querySelector("button").focus();
      message("Photo " + position + " is now the cover.");
    }));
    buttons.append(action("×", "Remove photo " + position, () => {
      const [removed] = entries.splice(index, 1);
      render();
      message();
      undoArea.textContent = "Photo " + position + " removed. ";
      const undo = action("Undo", "Undo removal", () => {
        undoArea.replaceChildren();
        entries.splice(index, 0, removed);
        render();
        message("Photo restored.");
        photos.children[index].querySelector("button").focus();
      });
      undoArea.append(undo);
      undo.focus();
    }));
    row.append(thumbnail, info, buttons);
    photos.append(row);
  });
  update();
}

// Decode one at a time. Keep only a small preview in the document, never a
// second full-resolution photo. A browser may not support previewing HEIC.
async function preview(file, type) {
  const url = URL.createObjectURL(file.type === type ? file : file.slice(0, file.size, type));
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 200 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    canvas.setAttribute("aria-hidden", "true");
    return canvas;
  } catch {
    if (type !== "image/heic" && type !== "image/heif") {
      throw new Error("A photo could not be opened. Check your files and choose again.");
    }
    const fallback = document.createElement("span");
    fallback.className = "missing";
    fallback.textContent = "HEIC • No preview";
    return fallback;
  } finally {
    URL.revokeObjectURL(url);
    image.removeAttribute("src");
  }
}

async function add(input) {
  const files = Array.from(input.files);
  input.value = "";
  if (!files.length || busy) return;
  busy = true;
  update();
  message("Checking photos…");
  try {
    const types = await inspectPhotos([...entries.map(item => item.file), ...files]);
    const added = [];
    for (const [i, file] of files.entries()) {
      added.push({ file, thumbnail: await preview(file, types[entries.length + i]) });
    }
    undoArea.replaceChildren();
    entries.push(...added);
    render();
    message();
  } catch (error) {
    message(error.message + (input.id === "camera" ? " This shot wasn’t added. Retake it or choose it from Photos." : ""), true);
  } finally {
    busy = false;
    update();
  }
}

function showEditor() {
  URL.revokeObjectURL(download.href);
  download.removeAttribute("href");
  download.removeAttribute("download");
  byId("filename").textContent = byId("summary").textContent = "";
  pack = undefined;
  byId("send").hidden = true;
  byId("editor").hidden = false;
  byId("editor").querySelector("h1").focus();
  message();
}

function supportsSharing(file) {
  try {
    return !!navigator.share && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

async function prepare(send) {
  if (busy || !entries.length || byId("editor").hidden || (send && (!pairKey || delivery))) return;
  busy = true;
  update();
  message();
  try {
    pack = await packPhotos(label.value, entries.map(item => item.file));
    download.href = URL.createObjectURL(pack);
    download.download = pack.name;
    if (send) delivery = await sendToMac(pack);
    message();
    const received = delivery?.received === true;
    const heading = byId("send").querySelector("h1");
    heading.textContent = received ? "Received on Mac" : delivery ? "Check your Mac" : "Photo pack ready";
    byId("delivery").textContent = delivery?.note ?? "";
    byId("delivery").hidden = !delivery;
    byId("delivery").classList.toggle("received", received);
    byId("back").hidden = byId("transfer").hidden = received;
    byId("reset").classList.toggle("primary", received);
    if (received) byId("delivery").after(byId("packActions"));
    else byId("transfer").after(byId("packActions"));
    const canShare = supportsSharing(pack);
    share.hidden = !canShare;
    share.classList.toggle("primary", !received);
    download.classList.toggle("primary", !canShare && !received);
    byId("summary").textContent = label.value.trim() + " · " + entries.length +
      (entries.length === 1 ? " photo" : " photos");
    byId("filename").textContent = pack.name;
    byId("editor").hidden = true;
    byId("send").hidden = false;
    heading.focus();
  } catch (error) {
    message(error.message, true);
  } finally {
    busy = false;
    update();
  }
}

async function sharePack() {
  if (busy || !pack) return;
  busy = true;
  const actions = byId("send").querySelectorAll("button");
  actions.forEach(button => { button.disabled = true; });
  message();
  try {
    await navigator.share({ files: [pack] });
    message("Check the receiving device before starting another item.");
  } catch (error) {
    message(error.name === "AbortError" ? "Sharing cancelled. Your pack is still here."
      : "Couldn’t share this file. Save the photo pack and transfer it from Files.");
  } finally {
    busy = false;
    actions.forEach(button => { button.disabled = false; });
  }
}

function nextItem() {
  const prompt = delivery?.received
    ? "Clear this item from Capture? Check the temporary copy on your Mac first."
    : "Clear this item from Capture? Check the file on your device first.";
  if (!window.confirm(prompt)) return;
  delivery = undefined;
  undoArea.replaceChildren();
  entries.length = 0;
  label.value = "";
  render();
  showEditor();
}

for (const input of [byId("camera"), byId("library")]) input.addEventListener("change", () => add(input));
label.addEventListener("input", update);
toMac.addEventListener("click", () => prepare(true));
byId("pack").addEventListener("click", () => prepare(false));
byId("back").addEventListener("click", showEditor);
byId("reset").addEventListener("click", nextItem);
share.addEventListener("click", sharePack);
download.addEventListener("click", () => message("Check your downloads or Files before starting another item."));
window.addEventListener("beforeunload", event => {
  if (entries.length || undoArea.childElementCount || label.value.trim() || busy) {
    event.preventDefault();
    event.returnValue = true;
  }
});
update();

if (!localPair && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" })
    .then(async registration => {
      const ready = await navigator.serviceWorker.ready;
      if (ready.scope !== registration.scope || !ready.active) return;
      const channel = new MessageChannel();
      const timeout = window.setTimeout(() => channel.port1.close(), 10000);
      channel.port1.onmessage = event => {
        window.clearTimeout(timeout);
        channel.port1.close();
        if (event.data === true) byId("availability").textContent = "Offline ready";
      };
      ready.active.postMessage("check-shell", [channel.port2]);
    })
    .catch(() => { byId("availability").textContent = "Online only"; });
}
