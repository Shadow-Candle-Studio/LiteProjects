/**
 * Applies the player's active codex meme as gameplay on the current shooter coin.
 */
import { Component, Node, _decorator } from 'cc';
import type { GameLogic } from '../GameLogic';
import { BehaviorBase } from '../Behaviors/BehaviorBase';
import { BehaviorRegistry } from '../Behaviors/BehaviorRegistry';
import { FreezeBehavior } from '../Behaviors/FreezeBehavior';
import { FlashStepBehavior } from '../Behaviors/FlashStepBehavior';
import { RunProgressionManager } from '../RunProgressionManager';
import { IMemeCoinData } from './MemeCoinData';
import { behaviorIdForMeme, flashDodgeDistance, freezeSeconds } from './MemeAbilityResolve';

const { ccclass } = _decorator;

@ccclass('MemeEquippedAbility')
export class MemeEquippedAbility extends Component {
    public behaviorId = '';
}

export class MemeAbilityBridge {
    /** Remove the player's equipped ability from a coin (keeps level-authored behaviors). */
    public static clear(coin: Node): void {
        MemeAbilityBridge._clear(coin);
    }

    /** Strip a prior codex equip from this coin, then attach the new behavior. */
    public static applyToCoin(coin: Node, meme: IMemeCoinData | null, gl: GameLogic): void {
        MemeAbilityBridge._clear(coin);
        if (!meme) return;

        const behaviorId = behaviorIdForMeme(meme);
        if (!behaviorId || !BehaviorRegistry.has(behaviorId)) return;

        const behavior = BehaviorRegistry.attach(coin, behaviorId);
        if (behavior) MemeAbilityBridge._tune(behavior, meme);

        const tag = coin.addComponent(MemeEquippedAbility);
        tag.behaviorId = behaviorId;

        // eslint-disable-next-line no-console
        console.log('[MemeAbility] equipped', meme.id, '→', behaviorId, 'on', coin.name);
    }

    public static applyToShooter(gl: GameLogic, meme: IMemeCoinData | null): void {
        if (!gl?.coinGroup?.isValid) return;
        const run = gl.getComponent(RunProgressionManager);
        const shooter = run?.findShooter(gl.coinGroup) ?? null;
        if (!shooter?.isValid) return;
        MemeAbilityBridge.applyToCoin(shooter, meme, gl);
    }

    private static _clear(coin: Node): void {
        const tag = coin.getComponent(MemeEquippedAbility);
        if (tag?.behaviorId) BehaviorRegistry.detach(coin, tag.behaviorId);
        if (tag) tag.destroy();
    }

    private static _tune(behavior: BehaviorBase, meme: IMemeCoinData): void {
        const a = meme.ability;
        if (behavior instanceof FreezeBehavior && a.type === 'freeze') {
            behavior.freezeDuration = freezeSeconds(a);
        }
        if (behavior instanceof FlashStepBehavior && a.type === 'flash') {
            behavior.dodgeDistance = flashDodgeDistance(a);
        }
    }
}