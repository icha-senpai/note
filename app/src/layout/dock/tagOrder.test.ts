import {test} from "node:test";
import * as assert from "node:assert/strict";
import {manualTagSort, orderTags, recentTagSort} from "./tagOrder";

test("tag order stays within siblings and refreshes do not reset first-seen time", () => {
    const state = {manual: {"/work": ["work/b", "work/a"]}, seen: {}};
    const work = {label: "work", children: [{label: "work/a"}, {label: "work/b"}]} as IBlockTree;
    const tree = [work, {label: "other"} as IBlockTree];
    orderTags(tree, manualTagSort, state, 1, s => s);
    assert.equal(work.children[0].label, "work/b");
    work.children.push({label: "work/c"} as IBlockTree);
    orderTags(tree, recentTagSort, state, 2, s => s);
    orderTags(tree, recentTagSort, state, 3, s => s);
    assert.equal(tree[0], work);
    assert.equal(work.children[0].label, "work/c");
});
