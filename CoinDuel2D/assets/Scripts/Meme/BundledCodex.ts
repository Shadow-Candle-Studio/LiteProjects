/**
 * Bundled fallback codex.
 *
 * Why this file exists
 * --------------------
 * The catalogue normally arrives from `cdn/memes/codex.json`. But that file can
 * be missing, unreachable, or stale — and when it is, the dictionary used to
 * render NOTHING (a literal "0 / 0" header), because the offline path could only
 * rebuild memes the player already owned. A new player owns none, so the grid
 * had no slots at all.
 *
 * A collector's book must always show its empty slots — that is the entire
 * point of a codex: the holes are what you are filling in. So the game ships
 * with this list and uses it whenever the remote catalogue is unavailable.
 *
 * Everything here is a plain object: no `cc` import, so it is unit-testable.
 * Texture paths are `/cdn`-relative and get resolved to absolute URLs by
 * MemeCollectionManager._apply().
 */
import { IMemeCoinData } from './MemeCoinData';

/**
 * Per-meme voice. Every meme used to share ONE sfx set, so the "what does this
 * one sound like?" hook did not exist. Each meme now picks its own clips per
 * slot, and `sfxPitch` (on the entry) bends them further, so 13 bundled clips
 * give 12 distinct voices. Remote codex entries can replace any of these.
 */
function voice(unlock: string, ability: string, perfect: string, hit = 'sounds/collision_coin') {
    return { onLaunch: 'shot', onHit: hit, onAbility: ability, onPerfect: perfect, onUnlock: unlock };
}

/**
 * 12 entries — exactly one full 3x4 page, so the grid is never half-empty on a
 * fresh install. Rarity spread is 5 Common / 3 Rare / 3 Epic / 1 Mythic.
 */
export const BUNDLED_CODEX: readonly IMemeCoinData[] = [
    {
        id: 'maodie_cat_01',
        name: '耄耋貓',
        rarity: 'Common',
        coinTextureUrl: 'textures/maodie_cat_01.png',
        fullMemeArtUrl: 'textures/maodie_cat_01.png',
        sfx: voice('sounds/sfx_coin_meme1', 'sounds/collision_wall', 'sounds/coin', 'sounds/sfx_coin_meme1'),
        sfxPitch: 0.9,
        sfxCaption: '喵～定住！',
        vfx: { onAbility: 'spark', onPerfect: 'confetti', shake: 0.25 },
        ability: { type: 'freeze', params: { freezeMs: 1200, radiusScale: 1.15 } },
        loreDescription: '鄰居家的老貓。眼鏡滑到鼻尖，鬍子比人生規劃還長。被牠撞到的硬幣會僵在原地三秒——不是能力，是牠開始講古。',
        unlockCondition: 'starter',
        hint: '樓下那隻總在曬太陽的老貓',
    },
    {
        id: 'doge',
        name: '單身狗',
        rarity: 'Common',
        coinTextureUrl: 'textures/doge.png',
        fullMemeArtUrl: 'textures/doge.png',
        sfx: voice('sounds/sfx_coin_meme2', 'sounds/coin_1_hitted', 'sounds/coin', 'sounds/sfx_coin_meme2'),
        sfxPitch: 1.25,
        sfxCaption: '汪？',
        vfx: { onAbility: 'spark', onPerfect: 'confetti', shake: 0.2 },
        ability: { type: 'striker', params: {} },
        loreDescription: '網路上的第一隻狗。牠什麼都沒說，但每個人都聽懂了。情人節限定出沒，撞到誰誰就孤單。',
        unlockCondition: 'gacha_pool',
        hint: '那隻看穿一切的柴犬',
    },
    {
        id: 'frog',
        name: '加班蛙',
        rarity: 'Common',
        coinTextureUrl: 'textures/frog.png',
        fullMemeArtUrl: 'textures/frog.png',
        sfx: voice('sounds/negative', 'sounds/drag_release', 'sounds/coin'),
        sfxPitch: 1.4,
        sfxCaption: '呱！又加班！',
        vfx: { onAbility: 'spark', onPerfect: 'confetti', shake: 0.2 },
        ability: { type: 'striker', params: {} },
        loreDescription: '凌晨三點還在螢幕前。牠不是不想睡，是那個 bug 還在那裡。撞一下會彈很遠——純粹是嚇到。',
        unlockCondition: 'gacha_pool',
        hint: '凌晨三點還在線上',
    },
    {
        id: 'meme_01',
        name: '躺平幣',
        rarity: 'Common',
        coinTextureUrl: 'textures/meme_01.png',
        fullMemeArtUrl: 'textures/meme_01.png',
        sfx: voice('sounds/negative', 'sounds/collision_wall', 'sounds/coin'),
        sfxPitch: 0.7,
        sfxCaption: '躺～平～',
        vfx: { onAbility: 'spark', onPerfect: 'confetti', shake: 0.15 },
        ability: { type: 'striker', params: {} },
        loreDescription: '努力不一定成功，但不努力一定很輕鬆。這枚硬幣的摩擦力特別大，因為它不想動。',
        unlockCondition: 'gacha_pool',
        hint: '今天先不要努力',
    },
    {
        id: 'meme_02',
        name: '暴走族',
        rarity: 'Rare',
        coinTextureUrl: 'textures/meme_02.png',
        fullMemeArtUrl: 'textures/meme_02.png',
        sfx: voice('sounds/drag_release', 'sounds/drag_release', 'sounds/secondary_collision'),
        sfxPitch: 1.5,
        sfxCaption: '咻——！',
        vfx: { onAbility: 'burst', onPerfect: 'shockwave', shake: 0.4 },
        ability: { type: 'flash', params: { teleportDistance: 140, afterimageMs: 260 } },
        loreDescription: '撞到什麼就瞬間彈開。不是反應快，是根本不敢直視那個 bug。留下的殘影是牠的焦慮具象化。',
        unlockCondition: 'gacha_pool',
        hint: '跑得比誰都快的那位',
    },
    {
        id: 'meme_03',
        name: '週一症候群',
        rarity: 'Rare',
        coinTextureUrl: 'textures/meme_03.png',
        fullMemeArtUrl: 'textures/meme_03.png',
        sfx: voice('sounds/negative', 'sounds/collision_coin', 'sounds/secondary_collision'),
        sfxPitch: 0.6,
        sfxCaption: '不想上班…',
        vfx: { onAbility: 'burst', onPerfect: 'shockwave', shake: 0.35 },
        ability: { type: 'freeze', params: { freezeMs: 700, radiusScale: 1.0 } },
        loreDescription: '每週固定發作一次。症狀包括：無法起床、對一切失去興趣、看到行事曆就想哭。傳染性極強。',
        unlockCondition: 'gacha_pool',
        hint: '星期日晚上開始不舒服',
    },
    {
        id: 'meme_04',
        name: '已讀不回',
        rarity: 'Rare',
        coinTextureUrl: 'textures/meme_04.png',
        fullMemeArtUrl: 'textures/meme_04.png',
        sfx: voice('sounds/coin_1_shot', 'sounds/drag_release', 'sounds/secondary_collision'),
        sfxPitch: 1.3,
        sfxCaption: '已讀。',
        vfx: { onAbility: 'burst', onPerfect: 'shockwave', shake: 0.3 },
        ability: { type: 'flash', params: { teleportDistance: 110, afterimageMs: 200 } },
        loreDescription: '你打了三百字，他回了一個「嗯」。這枚硬幣撞到你之後也會消失得無影無蹤，只留下已讀。',
        unlockCondition: 'gacha_pool',
        hint: '訊息送出後就沒消息了',
    },
    {
        id: 'bomb',
        name: '年終獎',
        rarity: 'Epic',
        coinTextureUrl: 'textures/bomb.png',
        fullMemeArtUrl: 'textures/coin_bomb.png',
        sfx: voice('sounds/bomb', 'sounds/bomb', 'sounds/bomb'),
        sfxPitch: 1,
        sfxCaption: '轟！！',
        vfx: { onAbility: 'shockwave', onPerfect: 'confetti', shake: 0.85 },
        ability: { type: 'custom', params: { behaviorId: 'BombBehavior', force: 900, radius: 190 } },
        loreDescription: '一年一度的那個下午。所有人圍在會議室，看著它亮起來，然後把周圍的期待一次炸光。威力與失望成正比。',
        unlockCondition: 'ladder_streak_8',
        hint: '一年只出現一次的那筆錢',
    },
    {
        id: 'meme_05',
        name: '選擇困難',
        rarity: 'Epic',
        coinTextureUrl: 'textures/meme_05.png',
        fullMemeArtUrl: 'textures/meme_05.png',
        sfx: voice('sounds/coin_drag', 'sounds/shot', 'sounds/secondary_collision'),
        sfxPitch: 1.1,
        sfxCaption: '嗯…算了！',
        vfx: { onAbility: 'shockwave', onPerfect: 'confetti', shake: 0.5 },
        ability: { type: 'custom', params: { behaviorId: 'KnockbackBehavior', force: 600 } },
        loreDescription: '菜單看了二十分鐘，最後點了跟上次一樣的。牠在桌上會猶豫很久才決定往哪滾，通常都選錯。',
        unlockCondition: 'gacha_pool',
        hint: '在便利商店站很久的人',
    },
    {
        id: 'coin_magnet',
        name: '吸金體質',
        rarity: 'Epic',
        coinTextureUrl: 'textures/coin_magnet.png',
        fullMemeArtUrl: 'textures/coin_magnet.png',
        sfx: voice('sounds/coin', 'sounds/coin_drag', 'sounds/coinfall'),
        sfxPitch: 0.8,
        sfxCaption: '吸～～',
        vfx: { onAbility: 'shockwave', onPerfect: 'confetti', shake: 0.55 },
        ability: { type: 'custom', params: { behaviorId: 'MagnetBehavior', force: 700, radius: 220 } },
        loreDescription: '五連勝之後才會出現的稀有體質。據說只要靠近，其他硬幣就會自己貼上來——包含不該貼上來的那種。',
        unlockCondition: 'ladder_streak_5',
        hint: '連贏五場的人才看得到',
    },
    {
        id: 'coin_frezon',
        name: '冰凍三尺',
        rarity: 'Mythic',
        coinTextureUrl: 'textures/coin_frezon.png',
        fullMemeArtUrl: 'textures/coin_frezon.png',
        sfx: voice('sounds/collision_wall', 'sounds/bomb', 'sounds/bomb'),
        sfxPitch: 0.75,
        sfxCaption: '冰封三尺！',
        vfx: { onAbility: 'shockwave', onPerfect: 'confetti', shake: 0.9 },
        ability: { type: 'freeze', params: { freezeMs: 2200, radiusScale: 1.6 } },
        loreDescription: '不是一天造成的。這枚硬幣累積了太多沒說出口的話，撞到誰誰就定在那裡，連表情都來不及換。',
        unlockCondition: 'gacha_pool',
        hint: '羅馬不是一天造成的',
    },
    {
        id: 'coin_flashstep',
        name: '閃身術',
        rarity: 'Mythic',
        coinTextureUrl: 'textures/coin_flashstep.png',
        fullMemeArtUrl: 'textures/coin_flashstep.png',
        sfx: voice('sounds/drag_release', 'sounds/shot', 'sounds/secondary_collision'),
        sfxPitch: 1.7,
        sfxCaption: '殘影！',
        vfx: { onAbility: 'shockwave', onPerfect: 'confetti', shake: 0.8 },
        ability: { type: 'flash', params: { teleportDistance: 220, afterimageMs: 340 } },
        loreDescription: '通關第二關之後解鎖的傳說身法。你看得到牠的殘影，但永遠抓不到本體——跟你的存款一樣。',
        unlockCondition: 'stage_2_clear',
        hint: '通過第二關就明白了',
    },
];

/** Ids only, for quick membership checks. */
export const BUNDLED_CODEX_IDS: readonly string[] = BUNDLED_CODEX.map((m) => m.id);
