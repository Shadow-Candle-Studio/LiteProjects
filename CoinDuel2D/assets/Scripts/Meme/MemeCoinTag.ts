import { _decorator, Component, Node } from 'cc';

const { ccclass } = _decorator;

/**
 * Marks a table coin as "this is meme X" (level coins with a codex memeId,
 * Ladder ability coins). Juice uses it to play THAT meme's voice + caption when
 * the coin is hit, and the Dictionary counts it as spotted.
 *
 * Own file on purpose: Cocos allows one Component class per script, and a
 * second one in MemeAbilityBridge.ts stopped every script from loading.
 */
@ccclass('MemeCoinTag')
export class MemeCoinTag extends Component {
    public memeId = '';

    public static tag(coin: Node | null, memeId: string): void {
        if (!coin?.isValid || !memeId) return;
        const t = coin.getComponent(MemeCoinTag) ?? coin.addComponent(MemeCoinTag);
        t.memeId = memeId;
    }
}
