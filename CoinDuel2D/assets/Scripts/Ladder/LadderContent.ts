import { ConfigManager } from '../ConfigManager';
import { DataProvider } from '../DataProvider';
import { I18n } from '../I18n';
import {
    DEFAULT_LADDER_CONTENT,
    LadderContentData,
    LadderTier,
    parseLadderContent,
    tierIndexForStreak,
} from './LadderContentSchema';

/**
 * Runtime holder for ladder content (`ladder.json`).
 *
 * Load order, first hit wins:
 *  1. `serverdata/ladder.json` — written by AssetSyncManager when the CDN
 *     manifest lists `{ "filename": "ladder.json", "kind": "json" }`.
 *     The n8n "Publish Ladder Content" workflow commits that file + hash.
 *  2. bundled `Resources/ladder.json`.
 *  3. DEFAULT_LADDER_CONTENT (seeded with the legacy `config.json → ladder` block).
 *
 * GameScene only starts the ladder after ModAutoBoot finishes the CDN sync, so
 * step 1 already sees the freshest file on that launch.
 */
export class LadderContent {
    private static _data: LadderContentData = parseLadderContent(null).data;
    private static _loaded = false;

    public static get data(): LadderContentData {
        return LadderContent._data;
    }

    public static get loaded(): boolean {
        return LadderContent._loaded;
    }

    /** (Re)load from cache/bundle. Always calls back, never throws. */
    public static load(cb?: () => void): void {
        const legacy = ConfigManager.getLadderConfig();
        let done = false;
        const finish = (raw: unknown, source: string) => {
            if (done) return;
            done = true;
            try {
                const { data, warnings } = parseLadderContent(raw, legacy);
                LadderContent._data = data;
                LadderContent._loaded = true;
                console.log(`[LadderContent] ${source} rev=${data.revision} tiers=${data.tiers.length}`);
                for (const w of warnings) console.warn('[LadderContent]', w);
            } catch (e) {
                console.warn('[LadderContent] parse failed, using defaults:', e);
                LadderContent._data = parseLadderContent(null, legacy).data;
            }
            cb?.();
        };
        try {
            DataProvider.loadJson('ladder', (err, json) => {
                if (err || !json) finish(null, 'builtin');
                else finish(json, 'ladder.json');
            });
        } catch (e) {
            console.warn('[LadderContent] load threw:', e);
            finish(null, 'builtin');
        }
    }

    public static tierIndex(streak: number): number {
        return tierIndexForStreak(LadderContent._data, streak);
    }

    public static tierFor(streak: number): LadderTier {
        const tiers = LadderContent._data.tiers;
        return tiers[LadderContent.tierIndex(streak)] ?? DEFAULT_LADDER_CONTENT.tiers[0];
    }

    /** Remote string override for the current language, else the normal I18n table. */
    public static t(key: string, params?: Record<string, string | number>): string {
        const strings = LadderContent._data.strings;
        const lang = I18n.lang;
        const base = lang.split('-')[0];
        // No cross-language fallback: a zh player should get the zh I18n text, not an en override.
        const text = strings[lang]?.[key] ?? strings[base]?.[key];
        if (text === undefined) return I18n.t(key, params);
        if (!params) return text;
        return text.replace(/\{(\w+)\}/g, (m, name) => (params[name] !== undefined ? String(params[name]) : m));
    }
}
