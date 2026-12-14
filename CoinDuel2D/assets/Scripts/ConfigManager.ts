import { DataProvider } from './DataProvider';

/** GameLogic 相关配置 */
export interface GameLogicConfig {
    coinRadius: number;
    speedThreshold: number;
    velocityFactor: number;
    coinDamping: number;
    mudDamping: number;
    bombPushRadius: number;
    bombPushForce: number;
    bombMudPushFactor: number;
    aimLineFactor: number;
    idleShowDelay: number;
}

/** TableController 相关配置 */
export interface TableControllerConfig {
    wallThickness: number;
    gapWidth: number;
    gapWidthIncrement: number;
}

/** HitEffectManager 相关配置 */
export interface HitEffectManagerConfig {
    enableDragZoom: boolean;
    enableDragPrediction: boolean;
    enableLaunchEffect: boolean;
    enableSlowMotion: boolean;
    enableLaunchTracking: boolean;
    enableHitPause: boolean;
    enableHitShake: boolean;
    enableHitParticle: boolean;
    enableHitSubCamera: boolean;
    enableHitTracking: boolean;
    enableKnockOut: boolean;
    enableTornado: boolean;
    cameraZoomInDuration: number;
    cameraZoomOutDuration: number;
    launchAnimSpeed: number;
    hitPauseDuration: number;
    cameraTrackDuration: number;
    subCameraOrthoHeight: number;
    subViewWidth: number;
    subViewHeight: number;
    subViewDuration: number;
}

/** 天梯模式配置 */
export interface LadderConfig {
    /** 每回合限时（秒） */
    turnSeconds: number;
    /** 场上公共硬币数量 */
    publicCoinCount: number;
    /** AI 命中率 0..1 */
    aiAccuracy: number;
    /** AI 发射力度倍数 */
    aiShotPower: number;
    /** AI 出手前等待（秒） */
    aiDelay: number;
    /** 克制方命中时，被命中硬币速度倍数（默认 1.2） */
    advantageMomentumScale?: number;
    /** 被克制方命中时，被命中硬币速度倍数（默认 0.8） */
    disadvantageMomentumScale?: number;
    /** 调试：是否在硬币上显示 A/B/C；不填则开发环境显示、发布包隐藏 */
    showCoinTypes?: boolean;
}

/** 完整配置结构 */
export interface GameConfig {
    gameLogic: GameLogicConfig;
    tableController: TableControllerConfig;
    hitEffectManager: HitEffectManagerConfig;
    ladder?: LadderConfig;
}

/**
 * 配置管理器 — 从 game_config.json 加载游戏参数
 */
export class ConfigManager {
    private static _config: GameConfig | null = null;

    /** 加载配置文件（优先 serverdata，失败回退内置 Resources） */
    static load(callback: (err: Error | null) => void): void {
        DataProvider.loadJson('config', (err, data) => {
            if (err || !data) {
                console.warn('[ConfigManager] 加载 config.json 失败:', err);
                callback(err ?? new Error('加载 config.json 失败'));
                return;
            }
            ConfigManager._config = data as GameConfig;
            console.log('[ConfigManager] 配置加载完成');
            callback(null);
        });
    }

    /** 获取完整配置 */
    static getConfig(): GameConfig | null {
        return ConfigManager._config;
    }

    /** 获取 GameLogic 配置 */
    static getGameLogicConfig(): GameLogicConfig | null {
        return ConfigManager._config?.gameLogic ?? null;
    }

    /** 获取 TableController 配置 */
    static getTableControllerConfig(): TableControllerConfig | null {
        return ConfigManager._config?.tableController ?? null;
    }

    /** 获取 HitEffectManager 配置 */
    static getHitEffectManagerConfig(): HitEffectManagerConfig | null {
        return ConfigManager._config?.hitEffectManager ?? null;
    }

    /** 获取天梯配置 */
    static getLadderConfig(): LadderConfig | null {
        return ConfigManager._config?.ladder ?? null;
    }
}
