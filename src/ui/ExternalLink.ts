/**
 * ExternalLink — a clickable attribution link.
 *
 * The ACE Music licence asks every product that uses the model to show the text
 * "ACE Music" linked to https://acemusic.ai, on the screen where the music is
 * played and on the credits page. A canvas UI cannot use a real anchor, so the
 * label is an interactive text that opens the address, and the address is also
 * shown in full next to it (the licence allows that wherever a link cannot be
 * clicked, e.g. inside a desktop webview that blocks window.open).
 */

/** Opens an external address in the host (browser tab or desktop webview). */
export function openExternal(url: string): void {
  try {
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    if (opened) return;
  } catch {
    // Blocked by the host; fall through to the Tauri opener when it exists.
  }
  try {
    const tauri = (window as unknown as {
      __TAURI__?: { opener?: { openUrl?: (url: string) => void } };
    }).__TAURI__;
    tauri?.opener?.openUrl?.(url);
  } catch {
    // No opener available: the visible address is the fallback.
  }
}

export interface ExternalLinkOptions {
  fontSize?: number;
  color?: string;
  dimColor?: string;
  /** Show the address next to the label (default true). */
  showAddress?: boolean;
}

/**
 * Builds the link and returns a container holding it.
 * The caller adds the container to whatever it is drawn into.
 */
export function addExternalLink(
  scene: Phaser.Scene,
  x: number,
  y: number,
  label: string,
  url: string,
  opts: ExternalLinkOptions = {},
): Phaser.GameObjects.Container {
  const fontSize = opts.fontSize ?? 12;
  const color = opts.color ?? '#7fb6ff';
  const fontFamily = '"Noto Sans SC", "Noto Sans TC", sans-serif';

  const container = scene.add.container(x, y);
  const link = scene.add.text(0, 0, label, {
    fontSize,
    color,
    fontFamily,
  }).setOrigin(0, 0.5).setInteractive({ useHandCursor: true });

  link.on('pointerover', () => link.setColor('#a8d4ff'));
  link.on('pointerout', () => link.setColor(color));
  link.on('pointerdown', () => openExternal(url));
  container.add(link);

  if (opts.showAddress !== false) {
    const address = scene.add.text(link.width + 4, 0, '· ' + url.replace(/^https?:\/\//, ''), {
      fontSize: Math.max(9, fontSize - 2),
      color: opts.dimColor ?? '#888880',
      fontFamily,
    }).setOrigin(0, 0.5);
    container.add(address);
  }

  return container;
}
