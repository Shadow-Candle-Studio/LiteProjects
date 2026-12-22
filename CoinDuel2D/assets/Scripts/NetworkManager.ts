/**
 * 网络管理器 — 封装 HTTP 访问
 */
export class NetworkManager {
    /** 请求超时时间（毫秒） */
    private static readonly TIMEOUT: number = 20000;

    /**
     * 发起 HTTP GET 请求
     * @param url 请求地址
     * @param cb 回调：code 为 HTTP 状态码（网络错误时为 0），content 为响应文本
     */
    public static HttpGet(url: string, cb: (code: number, content: string) => void): void {
        const xhr = new XMLHttpRequest();
        let settled = false;
        const done = (code: number, content: string) => {
            if (settled) return;
            settled = true;
            cb(code, content);
        };
        xhr.open('GET', url, true);
        xhr.timeout = NetworkManager.TIMEOUT;
        xhr.onload = () => {
            if (xhr.status < 200 || xhr.status >= 300) {
                console.warn('[HTTP] GET failed', xhr.status, url, (xhr.responseText || '').slice(0, 120));
            }
            done(xhr.status, xhr.responseText);
        };
        xhr.onerror = () => {
            console.warn('[HTTP] GET network error (code 0) — blocked, CORS, or offline:', url);
            done(0, '');
        };
        xhr.ontimeout = () => {
            console.warn('[HTTP] GET timeout after', NetworkManager.TIMEOUT, 'ms:', url);
            done(0, '');
        };
        xhr.send();
    }

    /**
     * 下载二进制资源（贴图 / 音效）。
     * @param url 请求地址
     * @param cb 回调：code 为 HTTP 状态码，data 为响应字节（失败时为 null）
     */
    public static HttpGetBinary(
        url: string,
        cb: (code: number, data: ArrayBuffer | null) => void,
    ): void {
        const xhr = new XMLHttpRequest();
        let settled = false;
        const done = (code: number, data: ArrayBuffer | null) => {
            if (settled) return;
            settled = true;
            cb(code, data);
        };
        xhr.open('GET', url, true);
        xhr.responseType = 'arraybuffer';
        xhr.timeout = NetworkManager.TIMEOUT;
        xhr.onload = () => {
            const data = xhr.response as ArrayBuffer | null;
            done(xhr.status, data || null);
        };
        xhr.onerror = () => {
            done(0, null);
        };
        xhr.ontimeout = () => {
            done(0, null);
        };
        xhr.send();
    }
}
