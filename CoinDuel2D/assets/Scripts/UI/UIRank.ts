import { _decorator, Button, Component, Node } from 'cc';
import { LeaderboardEntry } from '../Leaderboard';
import { UIRankItem } from './UIRankItem';
import { UITweens } from './UITweens';
const { ccclass, property } = _decorator;

@ccclass('UIRank')
export class UIRank extends Component {
    @property(Node)
    public btnClose:Node = null;
    @property(Node)
    public content:Node = null;

    public onCloseClick:()=>void = null;

    private rankItems:UIRankItem[] = [];

    onLoad() {
        this.rankItems = this.content?.getComponentsInChildren(UIRankItem) ?? [];
        if (this.btnClose) {
            this.btnClose.on(Button.EventType.CLICK, () => {
                if (this.onCloseClick) this.onCloseClick();
                this.close();
            }, this);
        }
    }

    /** 显示排行榜，entries 已按分数降序排列 */
    public show(entries: LeaderboardEntry[]){
        this.node.active = true;
        // Stacked on top of Fail: raise it and dim Fail so only one panel reads as live.
        const parent = this.node.parent;
        if (parent) this.node.setSiblingIndex(parent.children.length - 1);
        UITweens.showDim(this.node, 120);
        UITweens.panelIn(this.node.getChildByName('Board') ?? this.node);
        for (let i = 0; i < this.rankItems.length; i++) {
            const item = this.rankItems[i];
            if (!item) continue;
            item.init();
            if (i < entries.length) {
                const e = entries[i];
                item.setData(e.score, e.duration);
            }
        }
    }

    public close(){
        this.node.active = false;
    }
}
