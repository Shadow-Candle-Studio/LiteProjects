/**
 * Hosts the Meme Dictionary on the main menu.
 *
 * MemeDictionaryUI already builds its own Grid/Detail nodes when they are
 * missing, so this component only has to:
 *   1. create it once, on a full-screen layer above the menu;
 *   2. keep it hidden until the Codex button is pressed;
 *   3. swallow touches so nothing under the book can be pressed;
 *   4. rebuild it when the screen size changes (the book lays out once).
 */
import { _decorator, BlockInputEvents, Component, Node, screen, UITransform, view, Widget } from 'cc';
import { MemeDictionaryUI } from '../Meme/MemeDictionaryUI';

const { ccclass } = _decorator;

@ccclass('MemeCodexHost')
export class MemeCodexHost extends Component {
    private _ui: MemeDictionaryUI | null = null;
    private _builtW = 0;
    private _builtH = 0;

    onEnable(): void {
        screen.on('window-resize', this._onResize, this);
        view.on('design-resolution-changed', this._onResize, this);
    }

    onDisable(): void {
        screen.off('window-resize', this._onResize, this);
        view.off('design-resolution-changed', this._onResize, this);
        this.unschedule(this._rebuildIfResized);
    }

    /** Lazily create the dictionary screen. Returns null if the scene is gone. */
    public ensure(): MemeDictionaryUI | null {
        if (this._ui?.isValid) return this._ui;

        // Parent to the Canvas, not to this component's node. The dictionary
        // must render above the menu buttons, and a UI node parented to the
        // scene root (or to an unscaled intermediate) can end up behind them.
        const container = this.node.parent ?? this.node;

        const root = new Node('MemeDictionary');
        root.layer = container.layer;
        container.addChild(root);

        const size = view.getVisibleSize();
        const t = root.addComponent(UITransform);
        t.setContentSize(size.width, size.height);
        root.setPosition(0, 0, 0);
        // The book has gaps between pages and around the bottom bar. Without this,
        // a tap there fell through to Level/Ladder underneath and started a match.
        root.addComponent(BlockInputEvents);
        const widget = root.addComponent(Widget);
        widget.isAlignTop = widget.isAlignBottom = widget.isAlignLeft = widget.isAlignRight = true;
        widget.top = widget.bottom = widget.left = widget.right = 0;

        this._ui = root.addComponent(MemeDictionaryUI);
        root.active = false;
        this._builtW = size.width;
        this._builtH = size.height;
        return this._ui;
    }

    /** Bring the dictionary above every sibling so it is never half-hidden. */
    private _raise(root: Node): void {
        if (root.isValid && root.parent) root.setSiblingIndex(root.parent.children.length - 1);
    }

    /**
     * Open the codex now. The catalogue starts from the bundled codex and the book
     * re-renders itself when the CDN copy lands, so there is no reason to wait on
     * the network here (that made the button feel dead for seconds on mobile).
     */
    public open(): void {
        if (this.isOpen) return;
        const ui = this.ensure();
        if (!ui) return;
        this._raise(ui.node);
        ui.show();
    }

    public close(): void {
        if (this.isOpen) this._ui!.hide();
    }

    /** Closing counts as closed, so a tap during the close animation re-opens. */
    public get isOpen(): boolean {
        return !!this._ui?.isValid && this._ui.node.active && !this._ui.isClosing;
    }

    private _onResize(): void {
        this.unschedule(this._rebuildIfResized);
        this.scheduleOnce(this._rebuildIfResized, 0);
    }

    /** The book sizes every page from the screen once; rotate/resize needs a fresh build. */
    private _rebuildIfResized(): void {
        const ui = this._ui;
        if (!ui?.isValid) return;
        const size = view.getVisibleSize();
        if (Math.abs(size.width - this._builtW) < 1 && Math.abs(size.height - this._builtH) < 1) return;
        const wasOpen = ui.node.active;
        ui.node.destroy();
        this._ui = null;
        if (wasOpen) {
            const fresh = this.ensure();
            if (fresh) {
                this._raise(fresh.node);
                fresh.node.active = true;
                fresh.refresh();
            }
        }
    }
}
