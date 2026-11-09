import * as assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {runInNewContext} from "node:vm";
import {ModuleKind, ScriptTarget, transpileModule} from "typescript";
import {AnnotationSaveQueue, parseAnnotationConfig, serializeAnnotationConfig} from "./annotationSave";

const deferred = <T>() => {
    let resolve: (value: T) => void;
    let reject: (error: Error) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return {promise, resolve, reject};
};

test("annotation config keeps large and precise numeric metadata", () => {
    const data = "{\"a\":{\"pages\":[{\"index\":1}],\"large\":9007199254740993,\"fraction\":0.1234567890123456789}}";
    const config = parseAnnotationConfig(data);
    config.a.color = "red";
    assert.equal(config.a.pages[0].index, 1);
    assert.equal(Math.abs(config.a.fraction), 0.12345678901234568);
    assert.equal(typeof config.a.large, "number");
    assert.equal(serializeAnnotationConfig(config),
        "{\"a\":{\"pages\":[{\"index\":1}],\"large\":9007199254740993,\"fraction\":0.1234567890123456789,\"color\":\"red\"}}");
    const decimal = parseAnnotationConfig("{\"a\":{\"index\":1.0000000000000000}}");
    assert.equal(decimal.a.index, 1);
    assert.equal(serializeAnnotationConfig(decimal), "{\"a\":{\"index\":1.0000000000000000}}");
    config.a.fraction = 0.5;
    assert.match(serializeAnnotationConfig(config), /"fraction":0\.5/);
});

test("unsupported JSON precision fails closed without misreading strings", () => {
    const source = readFileSync("src/asset/annotationSave.ts", "utf8");
    const js = transpileModule(source, {compilerOptions: {module: ModuleKind.CommonJS, target: ScriptTarget.ES2020}}).outputText;
    const exports: any = {};
    const legacyJSON = {
        parse: (data: string, reviver?: (key: string, value: any) => any) => JSON.parse(data, reviver),
        stringify: JSON.stringify,
    };
    runInNewContext(js, {exports, JSON: legacyJSON});
    assert.equal(exports.parseAnnotationConfig("{\"a\":{\"text\":\"9007199254740993\",\"page\":2}}").a.page, 2);
    assert.throws(() => exports.parseAnnotationConfig("{\"a\":{\"large\":9007199254740993}}"), /precision/);
    assert.throws(() => exports.parseAnnotationConfig("{\"a\":{\"fraction\":0.1234567890123456789}}"), /precision/);
});

test("annotation saves serialize and advance the confirmed baseline", async () => {
    const first = deferred<{code: number, msg: string}>();
    const second = deferred<{code: number, msg: string}>();
    const startedFirst = deferred<void>();
    const startedSecond = deferred<void>();
    const calls: string[][] = [];
    const queue = new AnnotationSaveQueue("initial", (base, data) => {
        calls.push([base, data]);
        if (calls.length === 1) {
            startedFirst.resolve();
            return first.promise;
        }
        startedSecond.resolve();
        return second.promise;
    }, () => assert.fail("unexpected error"));
    const save1 = queue.save("one");
    const save2 = queue.save("two");
    await startedFirst.promise;
    assert.deepEqual(calls, [["initial", "one"]]);
    first.resolve({code: 0, msg: ""});
    await startedSecond.promise;
    assert.deepEqual(calls, [["initial", "one"], ["one", "two"]]);
    second.resolve({code: 0, msg: ""});
    await Promise.all([save1, save2, queue.flush()]);
});

test("failed saves latch and suppress pending and future writes", async () => {
    for (const failure of ["response", "network"] as const) {
        const pending = deferred<{code: number, msg: string}>();
        const started = deferred<void>();
        const reports: string[] = [];
        let calls = 0;
        const queue = new AnnotationSaveQueue("base", () => {
            calls++;
            started.resolve();
            return pending.promise;
        }, message => reports.push(message));
        const first = queue.save("first");
        const second = queue.save("second");
        await started.promise;
        if (failure === "response") {
            pending.resolve({code: -1, msg: "conflict"});
        } else {
            pending.reject(new Error("network"));
        }
        await Promise.all([first, second, queue.save("third")]);
        await assert.rejects(queue.flush(), failure === "response" ? /conflict/ : /network/);
        assert.equal(calls, 1);
        assert.equal(reports.length, 1);
    }
});

test("annotation queues keep viewer baselines and failures separate", async () => {
    const calls: string[][] = [];
    const first = new AnnotationSaveQueue("viewer-a", async (base, data) => {
        calls.push([base, data]);
        return {code: -1, msg: "failed"};
    }, () => { throw new Error("reporter"); });
    const second = new AnnotationSaveQueue("viewer-b", async (base, data) => {
        calls.push([base, data]);
        return {code: 0, msg: ""};
    }, () => assert.fail("unexpected error"));
    await Promise.all([first.save("a"), second.save("b")]);
    assert.deepEqual(calls, [["viewer-a", "a"], ["viewer-b", "b"]]);
    await assert.rejects(first.flush(), /failed/);
    await second.flush();
});
