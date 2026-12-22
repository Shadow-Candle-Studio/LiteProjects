import { Color, Component, Graphics, Label, Node, UITransform, Widget, _decorator } from 'cc';
import type { LevelData } from '../LevelData';
import { jsdelivrUrl } from '../Meme/CdnConfig';
import { Haptics } from './Haptics';
import { UITweens } from './UITweens';

const { ccclass } = _decorator;

/**
 * Floating ad-style mini-video window on LevelsScene that plays REAL gameplay footage:
 *  1. Plays the player's own real recorded winning clip for Stage N (captured via MediaRecorder).
 *  2. Falls back to pre-recorded real footage at `cdn/replays/stage_{N}.mp4` if hosted.
 *  3. If no footage exists yet for that stage, shows a clean prompt to play & record it.
 */
@ccclass('StageExamplePlayer')
export class StageExamplePlayer extends Component {
    private static _instance: StageExamplePlayer | null = null;

    private _domBox: HTMLDivElement | null = null;
    private _fallbackCard: Node | null = null;
    private _fallbackTitle: Label | null = null;
    private _fallbackMsg: Label | null = null;
    private _onPlayStage: (() => void) | null = null;

    public static open(host: Node, stageId: number, _levelData: LevelData, onPlayStage?: () => void): void {
        let comp = host.getComponent(StageExamplePlayer);
        if (!comp) comp = host.addComponent(StageExamplePlayer);
        StageExamplePlayer._instance = comp;
        comp._show(stageId, onPlayStage ?? null);
    }

    public static closeIfOpen(): boolean {
        const inst = StageExamplePlayer._instance;
        if (!inst?.isValid) return false;
        let closed = false;
        if (inst._domBox) {
            inst._destroyDomBox();
            closed = true;
        }
        if (inst._fallbackCard?.isValid && inst._fallbackCard.active) {
            inst._fallbackCard.active = false;
            closed = true;
        }
        return closed;
    }

    protected onDestroy(): void {
        if (StageExamplePlayer._instance === this) StageExamplePlayer._instance = null;
        this._destroyDomBox();
        if (this._fallbackCard?.isValid) this._fallbackCard.destroy();
        this._fallbackCard = null;
    }

    private _show(stageId: number, onPlayStage: (() => void) | null): void {
        this._onPlayStage = onPlayStage;
        this._destroyDomBox();
        if (this._fallbackCard?.isValid) this._fallbackCard.active = false;

        const mp4Url = jsdelivrUrl(`cdn/replays/stage_${stageId}.mp4`);
        const webmUrl = jsdelivrUrl(`cdn/replays/stage_${stageId}.webm`);

        if (typeof document !== 'undefined' && document.body) {
            this._openDomVideoWindow(stageId, mp4Url, webmUrl);
            return;
        }

        this._showFallbackCard(stageId, `Upload cdn/replays/stage_${stageId}.mp4 to show winning footage.`);
    }

    private _openDomVideoWindow(stageId: number, mp4Url: string, webmUrl: string): void {
        const box = document.createElement('div');
        box.id = 'coinduel-stage-replay-window';
        Object.assign(box.style, {
            position: 'fixed',
            right: '16px',
            bottom: '16px',
            width: '340px',
            maxWidth: 'calc(100vw - 32px)',
            background: '#101620',
            border: '2.5px solid #ffd65a',
            borderRadius: '14px',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)',
            zIndex: '99999',
            overflow: 'hidden',
            fontFamily: 'Arial, sans-serif',
            color: '#ffffff',
            userSelect: 'none',
        });

        // Top bar (title + close button)
        const header = document.createElement('div');
        Object.assign(header.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '7px 10px',
            background: '#182232',
            borderBottom: '1px solid rgba(255,255,255,0.1)',
        });

        const title = document.createElement('span');
        title.textContent = `STAGE ${stageId} · WIN FOOTAGE`;
        Object.assign(title.style, {
            fontSize: '13px',
            fontWeight: '700',
            color: '#ffe066',
            letterSpacing: '0.4px',
        });

        const closeBtn = document.createElement('button');
        closeBtn.textContent = '✕';
        Object.assign(closeBtn.style, {
            width: '26px',
            height: '24px',
            borderRadius: '7px',
            border: '2px solid #0e141c',
            background: '#b03034',
            color: '#ffffff',
            fontWeight: '700',
            fontSize: '13px',
            cursor: 'pointer',
            lineHeight: '1',
            padding: '0',
        });
        closeBtn.onclick = (e) => {
            e.stopPropagation();
            Haptics.tap();
            this._destroyDomBox();
        };

        header.appendChild(title);
        header.appendChild(closeBtn);
        box.appendChild(header);

        // Video body
        const mediaWrap = document.createElement('div');
        Object.assign(mediaWrap.style, {
            position: 'relative',
            width: '100%',
            aspectRatio: '16 / 9',
            background: '#080c12',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
        });

        const video = document.createElement('video');
        video.autoplay = true;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        video.controls = true;
        Object.assign(video.style, {
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
        });

        const emptyMsg = document.createElement('div');
        Object.assign(emptyMsg.style, {
            display: 'none',
            padding: '16px',
            textAlign: 'center',
            fontSize: '13px',
            lineHeight: '1.45',
            color: '#d4e0f0',
        });
        emptyMsg.textContent = `Win footage not uploaded yet.\nAdd cdn/replays/stage_${stageId}.mp4 to your repo to play it here.`;

        let triedWebm = false;
        const showEmpty = () => {
            video.style.display = 'none';
            emptyMsg.style.display = 'block';
        };

        video.onerror = () => {
            if (!triedWebm) {
                triedWebm = true;
                video.src = webmUrl;
                video.load();
                void video.play().catch(() => {});
            } else {
                showEmpty();
            }
        };

        video.src = mp4Url;
        void video.play().catch(() => {});

        mediaWrap.appendChild(video);
        mediaWrap.appendChild(emptyMsg);
        box.appendChild(mediaWrap);

        // Bottom strip
        const footer = document.createElement('div');
        Object.assign(footer.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 10px',
            background: '#141d2b',
        });

        const caption = document.createElement('span');
        caption.textContent = `Stage ${stageId} winning clip`;
        Object.assign(caption.style, {
            fontSize: '12px',
            color: '#b8c8dc',
        });

        const playBtn = document.createElement('button');
        playBtn.textContent = 'PLAY STAGE';
        Object.assign(playBtn.style, {
            padding: '6px 14px',
            borderRadius: '8px',
            border: '2px solid #0e141c',
            background: '#58cc02',
            color: '#ffffff',
            fontWeight: '700',
            fontSize: '12px',
            cursor: 'pointer',
        });
        playBtn.onclick = (e) => {
            e.stopPropagation();
            Haptics.tap();
            this._destroyDomBox();
            this._onPlayStage?.();
        };

        footer.appendChild(caption);
        footer.appendChild(playBtn);
        box.appendChild(footer);

        document.body.appendChild(box);
        this._domBox = box;
    }

    private _destroyDomBox(): void {
        if (!this._domBox) return;
        const vid = this._domBox.querySelector('video');
        if (vid) {
            try { vid.pause(); vid.removeAttribute('src'); vid.load(); } catch { /* ignore */ }
        }
        try { this._domBox.remove(); } catch { /* ignore */ }
        this._domBox = null;
    }

    private _showFallbackCard(stageId: number, msg: string): void {
        if (!this._fallbackCard?.isValid) {
            const card = new Node('StageExample_Fallback');
            card.layer = this.node.layer;
            this.node.addChild(card);
            const w = 336;
            const h = 160;
            card.addComponent(UITransform).setContentSize(w, h);
            const widget = card.addComponent(Widget);
            widget.isAlignBottom = true;
            widget.isAbsoluteBottom = true;
            widget.bottom = 18;
            widget.isAlignRight = true;
            widget.isAbsoluteRight = true;
            widget.right = 18;
            widget.updateAlignment();

            const g = card.addComponent(Graphics);
            g.fillColor = new Color(16, 22, 32, 246);
            g.roundRect(-w / 2, -h / 2, w, h, 14);
            g.fill();
            g.strokeColor = new Color(255, 214, 90, 225);
            g.lineWidth = 2.6;
            g.roundRect(-w / 2, -h / 2, w, h, 14);
            g.stroke();

            this._fallbackTitle = this._makeLabel(card, 0, 50, w - 24, 16, new Color(255, 224, 96, 255));
            this._fallbackMsg = this._makeLabel(card, 0, -4, w - 30, 13, new Color(220, 232, 248, 240));
            this._fallbackMsg.enableWrapText = true;

            card.on(Node.EventType.TOUCH_END, (e: { propagationStopped: boolean }) => {
                e.propagationStopped = true;
                card.active = false;
            }, this);
            this._fallbackCard = card;
        }
        if (this._fallbackTitle?.isValid) this._fallbackTitle.string = `STAGE ${stageId} · WIN FOOTAGE`;
        if (this._fallbackMsg?.isValid) this._fallbackMsg.string = msg;
        this._fallbackCard.active = true;
        this._fallbackCard.setSiblingIndex(this.node.children.length - 1);
        UITweens.punch(this._fallbackCard, 1.04, 0.14);
    }

    private _makeLabel(parent: Node, x: number, y: number, w: number, size: number, color: Color): Label {
        const n = new Node('Lbl');
        n.layer = parent.layer;
        parent.addChild(n);
        n.setPosition(x, y, 0);
        n.addComponent(UITransform).setContentSize(w, size + 24);
        const lbl = n.addComponent(Label);
        lbl.useSystemFont = true;
        lbl.fontFamily = 'Arial';
        lbl.fontSize = size;
        lbl.lineHeight = size + 6;
        lbl.isBold = true;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.verticalAlign = Label.VerticalAlign.CENTER;
        lbl.color = color;
        return lbl;
    }
}
