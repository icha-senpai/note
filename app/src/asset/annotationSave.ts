const normalizeNumber = (source: string) => {
    const match = source.match(/^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/);
    if (!match) {
        return source;
    }
    let digits = (match[2] + (match[3] || "")).replace(/^0+/, "");
    if (!digits) {
        return "0";
    }
    let exponent = BigInt(match[4] || "0") - BigInt((match[3] || "").length);
    const trailingZeros = digits.match(/0+$/)?.[0].length || 0;
    if (trailingZeros) {
        digits = digits.slice(0, -trailingZeros);
        exponent += BigInt(trailingZeros);
    }
    return match[1] + digits + "e" + exponent.toString();
};

const needsRawNumber = (value: number, source: string) => {
    return !Number.isFinite(value) || normalizeNumber(source) !== normalizeNumber(JSON.stringify(value));
};

const hasPreciseNumbers = (data: string) => {
    let inString = false;
    let escaped = false;
    for (let i = 0; i < data.length; i++) {
        const char = data[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === "\"") {
                inString = false;
            }
        } else if (char === "\"") {
            inString = true;
        } else if (char === "-" || (char >= "0" && char <= "9")) {
            const match = data.substring(i).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
            if (match) {
                if (needsRawNumber(Number(match[0]), match[0])) {
                    return true;
                }
                i += match[0].length - 1;
            }
        }
    }
    return false;
};

const rawAnnotationNumbers = new WeakMap<object, Map<string, {value: number, source: string}>>();

export const parseAnnotationConfig = (data: string) => {
    const parse = JSON.parse as (text: string, reviver: (key: string, value: any, context?: {source?: string}) => any) => any;
    const rawJSON = (JSON as typeof JSON & {rawJSON?: (text: string) => any}).rawJSON;
    let hasSource = false;
    parse("0", (_key, value, context) => {
        hasSource = context?.source === "0";
        return value;
    });
    if (!rawJSON || !hasSource) {
        if (hasPreciseNumbers(data)) {
            throw new Error("Annotation numeric precision is unsupported");
        }
        return JSON.parse(data);
    }
    return parse(data, function (key, value, context) {
        if (typeof value !== "number" || !context?.source || context.source === JSON.stringify(value)) {
            return value;
        }
        let numbers = rawAnnotationNumbers.get(this);
        if (!numbers) {
            numbers = new Map();
            rawAnnotationNumbers.set(this, numbers);
        }
        numbers.set(key, {value, source: context.source});
        return value;
    });
};

export const serializeAnnotationConfig = (config: any) => {
    const rawJSON = (JSON as typeof JSON & {rawJSON?: (text: string) => any}).rawJSON;
    return JSON.stringify(config, function (key, value) {
        const original = rawAnnotationNumbers.get(this)?.get(key);
        if (original && typeof value === "number" && Object.is(value, original.value)) {
            if (!rawJSON) {
                throw new Error("Annotation numeric precision is unsupported");
            }
            return rawJSON(original.source);
        }
        return value;
    });
};

export class AnnotationSaveQueue {
    private baseline: string;
    private draft: string;
    private pending: Promise<void> = Promise.resolve();
    private failure: Error;
    private persist: (baseData: string, data: string) => Promise<{code: number, msg: string}>;
    private reportFailure: (message: string) => void;

    constructor(baseData: string, persist: (baseData: string, data: string) => Promise<{code: number, msg: string}>,
                reportFailure: (message: string) => void) {
        this.baseline = baseData;
        this.draft = baseData;
        this.persist = persist;
        this.reportFailure = reportFailure;
    }

    public save(data: string): Promise<void> {
        this.draft = data;
        const snapshot = data;
        this.pending = this.pending.then(async () => {
            if (this.failure) {
                return;
            }
            try {
                const response = await this.persist(this.baseline, snapshot);
                if (response.code !== 0) {
                    throw new Error(response.msg || "Annotation save failed");
                }
                this.baseline = snapshot;
            } catch (error) {
                this.failure = error instanceof Error ? error : new Error(String(error));
                try {
                    this.reportFailure(this.failure.message);
                } catch {
                    return;
                }
            }
        });
        return this.pending;
    }

    public getDraft(): string {
        return this.draft;
    }

    public async flush(): Promise<void> {
        await this.pending;
        if (this.failure) {
            throw this.failure;
        }
    }
}
