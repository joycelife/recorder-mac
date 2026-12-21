import { app, BrowserWindow, ipcMain, screen } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { captureRegionPixels, isCaptureRegion, type CaptureRegion } from "../src/lib/captureRegion";
import { selectedSource, setSelectedSource } from "./ipc/state";
import type { SelectedSource } from "./ipc/types";

let frameWindow: BrowserWindow | null = null;
let adjustWindow: BrowserWindow | null = null;
let adjustDisplayBounds: { x: number; y: number; width: number; height: number } | null = null;

const FRAME_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden}
.frame{position:fixed;inset:0;box-sizing:border-box;border:2px dashed #ff3b30;border-radius:2px;box-shadow:0 0 0 1px rgba(255,59,48,.25)}
</style></head><body><div class="frame"></div></body></html>`;

const ADJUST_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;background:rgba(0,0,0,.08);overflow:hidden;cursor:crosshair;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
.hint{position:fixed;top:14px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:12px;background:rgba(20,20,24,.94);color:#fff;padding:10px 14px;border-radius:12px;font-size:13px;line-height:1;box-shadow:0 8px 30px rgba(0,0,0,.35);cursor:default;user-select:none;white-space:nowrap}
.hint button{border:0;border-radius:8px;background:#2563eb;color:#fff;font-size:13px;padding:6px 12px;cursor:pointer}
.hint button:hover{background:#1d4ed8}
</style></head><body>
<div class="hint"><span>调整区域：点击屏幕上任意位置，把录制区域扩大到该点（Esc 结束调整）</span><button id="done" type="button">完成</button></div>
<script>
document.addEventListener('mousedown', function (e) {
  if (e.target && e.target.closest && e.target.closest('.hint')) return;
  if (e.button !== 0) return;
  window.electronAPI.regionAdjustClick({ x: e.clientX, y: e.clientY });
});
document.getElementById('done').addEventListener('click', function () { window.electronAPI.finishRegionAdjust(); });
window.addEventListener('keydown', function (e) { if (e.key === 'Escape') window.electronAPI.finishRegionAdjust(); });
</script></body></html>`;

function getDisplayForSource(source: SelectedSource | null | undefined) {
	if (!source) return null;
	try {
		return screen.getAllDisplays().find((d) => String(d.id) === source.display_id) ?? null;
	} catch {
		return null;
	}
}

function getRegionBounds(source: SelectedSource | null | undefined) {
	if (!source?.captureRegion || !isCaptureRegion(source.captureRegion)) return null;
	const display = getDisplayForSource(source);
	if (!display) return null;
	const r = source.captureRegion;
	return {
		x: Math.round(display.bounds.x + r.x * display.bounds.width),
		y: Math.round(display.bounds.y + r.y * display.bounds.height),
		width: Math.max(1, Math.round(r.width * display.bounds.width)),
		height: Math.max(1, Math.round(r.height * display.bounds.height)),
	};
}

function createFrameWindow() {
	const win = new BrowserWindow({
		width: 10,
		height: 10,
		frame: false,
		transparent: true,
		alwaysOnTop: true,
		skipTaskbar: true,
		hasShadow: false,
		resizable: false,
		movable: false,
		focusable: false,
		show: false,
		backgroundColor: "#00000000",
		webPreferences: { nodeIntegration: false, contextIsolation: true },
	});
	win.setIgnoreMouseEvents?.(true);
	win.setContentProtection?.(true);
	win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
	win.once("ready-to-show", () => {
		if (!win.isDestroyed() && frameWindow === win) win.showInactive?.();
	});
	win.on("closed", () => {
		if (frameWindow === win) frameWindow = null;
	});
	void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(FRAME_HTML)}`).catch(() => undefined);
	return win;
}

/** Show (or reposition) the red dashed frame that marks the active capture region. */
export function showRegionFrameForSource(source: SelectedSource | null | undefined) {
	const bounds = getRegionBounds(source);
	if (!bounds) {
		hideRegionFrame();
		return;
	}
	let win = frameWindow;
	if (!win || win.isDestroyed()) {
		win = createFrameWindow();
		frameWindow = win;
	}
	win.setBounds?.(bounds);
	if (!win.isVisible?.()) win.showInactive?.();
}

export function hideRegionFrame() {
	const win = frameWindow;
	frameWindow = null;
	if (win && !win.isDestroyed()) win.destroy();
}

function createAdjustWindow(bounds: { x: number; y: number; width: number; height: number }) {
	const preload = path.join(path.dirname(fileURLToPath(import.meta.url)), "preload.mjs");
	const win = new BrowserWindow({
		...bounds,
		frame: false,
		transparent: true,
		backgroundColor: "#00000000",
		alwaysOnTop: true,
		skipTaskbar: true,
		hasShadow: false,
		resizable: false,
		movable: false,
		show: false,
		webPreferences: {
			preload,
			nodeIntegration: false,
			contextIsolation: true,
			backgroundThrottling: false,
		},
	});
	win.setAlwaysOnTop?.(true, "screen-saver");
	win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
	win.once("ready-to-show", () => {
		if (win.isDestroyed()) return;
		win.show?.();
		win.focus?.();
	});
	win.webContents?.on("before-input-event", (_e, input) => {
		if (input.type === "keyDown" && input.key === "Escape") {
			exitRegionAdjustMode();
		}
	});
	win.on("closed", () => {
		if (adjustWindow === win) {
			adjustWindow = null;
			adjustDisplayBounds = null;
		}
	});
	void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(ADJUST_HTML)}`).catch(() => undefined);
	return win;
}

/** Enter click-to-expand adjust mode: a full-screen overlay where each click grows the region. */
export function enterRegionAdjustMode(source: SelectedSource | null | undefined) {
	const display = getDisplayForSource(source);
	if (!display || !source?.captureRegion) return;
	exitRegionAdjustMode();
	adjustDisplayBounds = { ...display.bounds };
	adjustWindow = createAdjustWindow(display.bounds);
}

export function exitRegionAdjustMode() {
	const win = adjustWindow;
	adjustWindow = null;
	adjustDisplayBounds = null;
	if (win && !win.isDestroyed()) win.destroy();
}

function expandRegionToInclude(region: CaptureRegion, display: { bounds: { x: number; y: number; width: number; height: number } }, point: { x: number; y: number }): CaptureRegion | null {
	const b = display.bounds;
	const px = (point.x - b.x) / b.width;
	const py = (point.y - b.y) / b.height;
	if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
	const padX = 16 / b.width;
	const padY = 16 / b.height;
	let left = Math.min(region.x, px - padX);
	let top = Math.min(region.y, py - padY);
	let right = Math.max(region.x + region.width, px + padX);
	let bottom = Math.max(region.y + region.height, py + padY);
	left = Math.max(0, left);
	top = Math.max(0, top);
	right = Math.min(1, right);
	bottom = Math.min(1, bottom);
	const next: CaptureRegion = {
		x: Number(left.toFixed(6)),
		y: Number(top.toFixed(6)),
		width: Number((right - left).toFixed(6)),
		height: Number((bottom - top).toFixed(6)),
	};
	if (!isCaptureRegion(next)) return null;
	if (
		Math.abs(next.x - region.x) < 1e-6 &&
		Math.abs(next.y - region.y) < 1e-6 &&
		Math.abs(next.width - region.width) < 1e-6 &&
		Math.abs(next.height - region.height) < 1e-6
	) {
		return null;
	}
	return next;
}

async function persistCaptureRegion(displayId: string, region: CaptureRegion) {
	try {
		const file = path.join(app.getPath("userData"), "capture-region.json");
		let saved: Record<string, unknown> = {};
		try {
			const parsed = JSON.parse(await fs.readFile(file, "utf8"));
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed;
		} catch {
			/* no preferences yet */
		}
		saved[displayId] = { region };
		await fs.writeFile(file, JSON.stringify(saved), "utf8");
	} catch {
		/* best effort */
	}
}

function broadcastSelectedSourceChange() {
	for (const win of BrowserWindow.getAllWindows()) {
		if (!win.isDestroyed()) win.webContents.send("selected-source-changed", selectedSource);
	}
}

export function registerRegionFrameHandlers() {
	ipcMain.on("region-adjust-click", (event, point: { x?: number; y?: number } | null) => {
		if (!adjustWindow || adjustWindow.isDestroyed() || event.sender !== adjustWindow.webContents) return;
		const source = selectedSource;
		const display = getDisplayForSource(source);
		const bounds = adjustDisplayBounds ?? display?.bounds ?? null;
		if (!source?.captureRegion || !display || !bounds) return;
		const x = Number(point?.x);
		const y = Number(point?.y);
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		const next = expandRegionToInclude(source.captureRegion, { bounds }, { x: bounds.x + x, y: bounds.y + y });
		if (!next) return;
		let name = source.name;
		try {
			const frameWidth = source.captureRegionFrameSize?.width ?? Math.round(display.bounds.width * display.scaleFactor);
			const frameHeight = source.captureRegionFrameSize?.height ?? Math.round(display.bounds.height * display.scaleFactor);
			const pixels = captureRegionPixels(next, frameWidth, frameHeight);
			name = `自定义区域 · ${pixels.width} × ${pixels.height}`;
		} catch {
			/* keep previous name */
		}
		const updated: SelectedSource = { ...source, captureRegion: next, name };
		setSelectedSource(updated);
		showRegionFrameForSource(updated);
		broadcastSelectedSourceChange();
		void persistCaptureRegion(String(source.display_id), next);
	});
	ipcMain.on("finish-region-adjust", (event) => {
		if (adjustWindow && !adjustWindow.isDestroyed() && event.sender === adjustWindow.webContents) {
			exitRegionAdjustMode();
		}
	});
}
