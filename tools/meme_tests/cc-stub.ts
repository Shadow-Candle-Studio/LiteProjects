/**
 * Minimal `cc` stub so the pure-logic scripts can be compiled and run in Node.
 * Only the surface MemeCollectionManager actually touches.
 */
const store = new Map<string, string>();

export const sys = {
    localStorage: {
        getItem(k: string): string | null {
            return store.has(k) ? (store.get(k) as string) : null;
        },
        setItem(k: string, v: string): void {
            store.set(k, String(v));
        },
        removeItem(k: string): void {
            store.delete(k);
        },
        clear(): void {
            store.clear();
        },
    },
};

export function __resetStorage(): void {
    store.clear();
}

export function __dumpStorage(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of store) out[k] = v;
    return out;
}
