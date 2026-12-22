import { _decorator, Color, Component, Graphics, Node, resources, Sprite, SpriteFrame, Tween, tween, UIOpacity, UITransform, Vec3 } from 'cc';

const { ccclass } = _decorator;

/** Bundled viral meme coin textures (always available offline, zero CDN dependency). */
const MEME_PATHS = [
    'textures/coin/coin_flashstep/spriteFrame', // 闪身步 uncle
    'textures/coin/coin_frezon/spriteFrame',    // 耄耋猫 frozen staring cat
    'textures/coin/coin_knock/spriteFrame',     // Crying thumbs-up cat
    'textures/coin/coin_magnet/spriteFrame',    // Sunglasses smug Shiba
    'textures/coin_1/spriteFrame',              // Buff Doge
    'textures/coin_2/spriteFrame',              // Sad Pepe
    'textures/coin_1_hitted/spriteFrame',       // Bonked Doge
    'textures/coin/coin_flashstep/spriteFrame', // 闪身步 uncle
];

interface MemeSlot {
    x: number;
    y: number;
    size: number;
    angle: number;
    bob: number;
    dur: number;
    alpha: number;
}

/** Main-menu layout: frames the CoinDuel logo & button stack on the left and right edges. */
const MENU_SLOTS: MemeSlot[] = [
    { x: -490, y:  215, size: 126, angle: -14, bob: 10, dur: 3.1, alpha: 205 },
    { x: -410, y:  -20, size: 104, angle:  11, bob: 12, dur: 3.6, alpha: 185 },
    { x: -520, y: -220, size: 118, angle: -18, bob:  9, dur: 2.9, alpha: 195 },
    { x: -290, y:  255, size:  84, angle:  16, bob:  8, dur: 3.4, alpha: 165 },
    { x:  490, y:  210, size: 128, angle:  15, bob: 11, dur: 3.2, alpha: 205 },
    { x:  415, y:  -15, size: 106, angle: -12, bob: 13, dur: 3.7, alpha: 185 },
    { x:  515, y: -225, size: 116, angle:  19, bob: 10, dur: 2.8, alpha: 195 },
    { x:  295, y:  250, size:  86, angle: -15, bob:  8, dur: 3.5, alpha: 165 },
];

/** Outer game-board layout: peeks softly around the outer green border outside the table rails. */
const GAME_SLOTS: MemeSlot[] = [
    { x: -720, y:  260, size: 110, angle: -16, bob: 8, dur: 4.0, alpha: 95 },
    { x: -735, y:  -30, size:  96, angle:  12, bob: 9, dur: 4.4, alpha: 85 },
    { x: -710, y: -280, size: 106, angle: -12, bob: 8, dur: 3.8, alpha: 95 },
    { x:  720, y:  255, size: 110, angle:  15, bob: 8, dur: 4.2, alpha: 95 },
    { x:  735, y:  -25, size:  96, angle: -14, bob: 9, dur: 4.6, alpha: 85 },
    { x:  710, y: -280, size: 106, angle:  13, bob: 8, dur: 3.9, alpha: 95 },
    { x: -340, y:  430, size:  92, angle:  -8, bob: 7, dur: 4.3, alpha: 80 },
    { x:  340, y:  430, size:  92, angle:   9, bob: 7, dur: 4.1, alpha: 80 },
];

/**
 * Floating meme-coin backdrop placed behind the CoinDuel logo/menu or around the outer game table.
 */
@ccclass('MemeBackdrop')
export class MemeBackdrop extends Component {
    private _items: Node[] = [];

    /**
     * Spawn the floating meme backdrop inside `parent` at `siblingIndex`.
     * Idempotent: if `MemeBackdrop` already exists under `parent`, returns it.
     */
    public static attach(parent: Node | null, mode: 'menu' | 'game', siblingIndex = 1): Node | null {
        if (!parent?.isValid) return null;
        const existing = parent.getChildByName('MemeBackdrop');
        if (existing?.isValid) return existing;

        const root = new Node('MemeBackdrop');
        root.layer = parent.layer;
        parent.addChild(root);
        root.setSiblingIndex(Math.max(0, Math.min(siblingIndex, parent.children.length - 1)));
        root.setPosition(0, 0, 0);
        const comp = root.addComponent(MemeBackdrop);
        comp._populate(mode === 'menu' ? MENU_SLOTS : GAME_SLOTS);
        return root;
    }

    private _populate(slots: MemeSlot[]): void {
        for (let i = 0; i < slots.length; i++) {
            const slot = slots[i];
            const path = MEME_PATHS[i % MEME_PATHS.length];

            const holder = new Node(`BgMeme_${i}`);
            holder.layer = this.node.layer;
            this.node.addChild(holder);
            holder.setPosition(slot.x, slot.y, 0);
            holder.angle = slot.angle;
            holder.addComponent(UITransform).setContentSize(slot.size, slot.size);

            const op = holder.addComponent(UIOpacity);
            op.opacity = slot.alpha;

            // Soft drop shadow behind each floating meme coin
            const sh = new Node('Shadow');
            sh.layer = holder.layer;
            holder.addChild(sh);
            sh.setPosition(4, -6, 0);
            sh.addComponent(UITransform).setContentSize(slot.size, slot.size);
            const g = sh.addComponent(Graphics);
            g.fillColor = new Color(6, 16, 12, 95);
            g.circle(0, 0, slot.size * 0.48);
            g.fill();

            // Meme face sprite
            const spNode = new Node('Face');
            spNode.layer = holder.layer;
            holder.addChild(spNode);
            spNode.addComponent(UITransform).setContentSize(slot.size, slot.size);
            const sp = spNode.addComponent(Sprite);
            sp.sizeMode = Sprite.SizeMode.CUSTOM;

            resources.load(path, SpriteFrame, (err, sf) => {
                if (!err && sf && sp.isValid) sp.spriteFrame = sf;
            });

            // Gentle organic float + subtle tilt loop
            const basePos = new Vec3(slot.x, slot.y, 0);
            const upPos = new Vec3(slot.x, slot.y + slot.bob, 0);
            const startDelay = (i % 4) * 0.35;
            tween(holder)
                .delay(startDelay)
                .then(
                    tween(holder)
                        .to(slot.dur * 0.5, { position: upPos, angle: slot.angle + 4 }, { easing: 'sineInOut' })
                        .to(slot.dur * 0.5, { position: basePos, angle: slot.angle - 3 }, { easing: 'sineInOut' })
                        .union()
                        .repeatForever(),
                )
                .start();

            this._items.push(holder);
        }
    }

    protected onDestroy(): void {
        for (const n of this._items) {
            if (n?.isValid) Tween.stopAllByTarget(n);
        }
        this._items.length = 0;
    }
}
