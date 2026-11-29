/**
 * GeneratedMusicBadge — the corner tell that the background music currently
 * playing was generated on this machine rather than composed by the game's
 * procedural score (src/systems/audio/ScorePlayer).
 *
 * Two visual states, driven by the MusicSourcePayload AudioManager emits
 * (see src/ui/generatedMusicHud.ts for the rules):
 *   live       — bright chip: the layer you are hearing came from the generator
 *   generating — dim chip: the music server is still rendering the take for the
 *                state you just walked into; the procedural score covers for it
 * Otherwise it stays hidden, so it never claims generated music that is not playing.
 *
 * Tapping the chip reveals the prompt + backend, which is also handy when
 * tuning the prompt library.
 */

import Phaser from 'phaser';
import { DPR } from '../config';
import { t } from '../i18n';
import { isMobileDevice } from '../systems/MobileControlsSystem';
import { addFrame, UI_COLORS, UI_FONT } from './UiKit';
import { badgeViewFor, type BadgeView } from './generatedMusicHud';
import type { MusicSourcePayload } from '../utils/EventBus';

const px = (n: number): number => Math.round(n * DPR);
const fs = (n: number): string => `${Math.round(n * DPR)}px`;
const IS_MOBILE = isMobileDevice();
/** Touch devices get a bigger, easier to read chip. */
const SCALE = IS_MOBILE ? 1.35 : 1;
const FONT = UI_FONT;

const CHIP_W = px(148);
const CHIP_H = px(24);
/** Desktop: just under the dodge plate; touch: just under the top-left toggles. */
const POS = { x: px(12), y: IS_MOBILE ? px(76) : px(46) };

export class GeneratedMusicBadge {
  private readonly scene: Phaser.Scene;
  private readonly root: Phaser.GameObjects.Container;
  private readonly dot: Phaser.GameObjects.Arc;
  private readonly label: Phaser.GameObjects.Text;
  private readonly detail: Phaser.GameObjects.Text;
  private pulse: Phaser.Tweens.Tween | null = null;
  private mode: BadgeView['mode'] = 'hidden';
  private payload: MusicSourcePayload | null = null;
  private detailOpen = false;

  constructor(scene: Phaser.Scene, initial: MusicSourcePayload | null = null) {
    this.scene = scene;
    this.root = scene.add.container(POS.x, POS.y).setDepth(3000).setScale(SCALE).setVisible(false);

    this.root.add(addFrame(scene, 0, 0, CHIP_W, CHIP_H, { variant: 'plate', accent: 0x3c6e8a, alpha: 0.9 }));

    this.dot = scene.add.circle(px(13), CHIP_H / 2, px(3.2), 0x6ad0ff).setAlpha(0.95);
    this.root.add(this.dot);

    this.label = scene.add.text(px(23), CHIP_H / 2, '', {
      fontFamily: FONT, fontSize: fs(11), color: UI_COLORS.parchment, fontStyle: 'bold',
      stroke: '#000000', strokeThickness: Math.round(2 * DPR),
    }).setOrigin(0, 0.5);
    this.root.add(this.label);

    // Details (prompt + backend) open on tap — the chip is interactive for that.
    this.detail = scene.add.text(0, CHIP_H + px(8), '', {
      fontFamily: FONT, fontSize: fs(10), color: UI_COLORS.textSoft,
      stroke: '#000000', strokeThickness: Math.round(2 * DPR),
      wordWrap: { width: px(280), useAdvancedWrap: true }, lineSpacing: px(2),
    }).setOrigin(0, 0).setVisible(false);
    this.root.add(this.detail);

    const hit = scene.add.zone(0, 0, CHIP_W, CHIP_H).setOrigin(0, 0)
      .setInteractive({ useHandCursor: true });
    hit.on('pointerup', () => this.toggleDetail());
    this.root.add(hit);

    this.update(initial);
  }

  /** Applies a new payload; cheap no-op when the visual state is unchanged. */
  update(payload: MusicSourcePayload | null): void {
    this.payload = payload;
    const view = badgeViewFor(payload);
    if (view.mode !== this.mode) this.applyView(view);
    if (this.detailOpen) this.refreshDetail();
  }

  destroy(): void {
    this.pulse?.stop();
    this.pulse = null;
    this.root.destroy();
  }

  // -------------------------------------------------------------------------

  private applyView(view: BadgeView): void {
    this.mode = view.mode;
    if (view.mode === 'hidden') {
      this.root.setVisible(false);
      this.pulse?.stop();
      this.pulse = null;
      return;
    }

    this.root.setVisible(true).setAlpha(view.alpha);
    this.label.setText(t(view.labelKey));
    this.dot.setFillStyle(view.accent, 1);
    if (view.mode === 'live') {
      this.startPulse();
    } else {
      this.pulse?.stop();
      this.pulse = null;
      this.dot.setAlpha(0.5);
    }
    if (this.detailOpen) this.refreshDetail();
  }

  /** Slow breathing dot so the chip reads as “live” without drawing the eye. */
  private startPulse(): void {
    this.pulse?.stop();
    this.dot.setAlpha(0.55);
    this.pulse = this.scene.tweens.add({
      targets: this.dot,
      alpha: { from: 0.55, to: 1 },
      duration: 1200,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
  }

  private toggleDetail(): void {
    if (!this.root.visible) return;
    this.detailOpen = !this.detailOpen;
    this.detail.setVisible(this.detailOpen);
    if (this.detailOpen) this.refreshDetail();
  }

  private refreshDetail(): void {
    const backend = this.payload?.backend ?? '?';
    const prompt = this.payload?.prompt ?? '';
    const modeKey = this.mode === 'live'
      ? 'ui.hud.generatedMusicDetail'
      : 'ui.hud.generatedMusicDetailPending';
    this.detail.setText(t(modeKey, { backend, prompt }));
  }
}
