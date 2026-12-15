import {Tab} from "../Tab";
import {Model} from "../Model";
import {Tree} from "../../util/Tree";
import {setPanelFocus} from "../util";
import {getDockByType} from "../tabUtil";
import {fetchPost, fetchPostStrict} from "../../util/fetch";
import {Constants} from "../../constants";
import {updateHotkeyAfterTip} from "../../protyle/util/compatibility";
import {openFileById} from "../../editor/util";
import {Protyle} from "../../protyle";
import {MenuItem} from "../../menus/Menu";
import {App} from "../../index";
import {isSupportCSSHL, searchMarkRender} from "../../protyle/render/searchMarkRender";
import {getDocDisplayName, isEncryptedBox} from "../../util/pathName";
import {getAllModels} from "../getAll";
import {refreshDock} from "./refreshTree";

export class Backlink extends Model {
    public element: HTMLElement;
    public inputsElement: NodeListOf<HTMLInputElement>;
    public type: "pin" | "local";
    public blockId: string;
    public rootId: string;
    public tree: Tree;
    private notebookId: string;
    public mTree: Tree;
    public editors: Protyle[] = [];
    private pendingPreviews = new WeakMap<HTMLElement, symbol>();
    public status: {
        [key: string]: {
            sort: number,
            mSort: number,
            scrollTop: number,
            mScrollTop: number,
            backlinkOpenIds: string[],
            backlinkMOpenIds: string[],
            backlinkMStatus: number
        }
    } = {};

    constructor(options: {
        app: App,
        tab: Tab,
        blockId: string,
        rootId?: string,
        type: "pin" | "local"
    }) {
        super({app: options.app});

        this.connect({
            id: options.tab.id,
            type: "backlink",
            callback: this.handelCallback.bind(this),
            msgCallback: this.handleMsgCallback.bind(this),
        });

        this.blockId = options.blockId;
        this.rootId = options.rootId;
        this.type = options.type;
        this.element = options.tab.panelElement;
        this.element.classList.add("fn__flex-column", "file-tree", "sy__backlink", "dockPanel");
        const backlinkSort = window.scribli.config.editor.backlinkSort;
        const backmentionSort = window.scribli.config.editor.backmentionSort;
        this.element.innerHTML = `<div class="block__icons">
    <div class="block__logo fn__flex-1">${window.scribli.languages.backlinks}</div>
    <span class="counter listCount" style="margin-left: 0"></span>
    <span class="fn__space"></span>
    <input class="b3-text-field search__label fn__none fn__size200" placeholder="${window.scribli.languages.filterKeywordEnter}" />
    <span data-type="search" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.filter}"><svg><use xlink:href='#iconFilter'></use></svg></span>
    <span class="fn__space"></span>
    <span data-type="refresh" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.refresh}"><svg><use xlink:href='#iconRefresh'></use></svg></span>
    <span class="fn__space"></span>
    <span data-type="sort" data-sort="${backlinkSort}" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.sort}"><svg><use xlink:href='#iconSort'></use></svg></span>
    <span class="fn__space"></span>
    <span data-type="expand" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.expand}${updateHotkeyAfterTip(window.scribli.config.keymap.editor.general.expand.custom)}">
        <svg><use xlink:href="#iconExpand"></use></svg>
    </span>
    <span class="fn__space"></span>
    <span data-type="collapse" class="block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.collapse}${updateHotkeyAfterTip(window.scribli.config.keymap.editor.general.collapse.custom)}">
        <svg><use xlink:href="#iconContract"></use></svg>
    </span>
    <span class="${this.type === "local" ? "fn__none " : ""}fn__space"></span>
    <span data-type="min" class="${this.type === "local" ? "fn__none " : ""}block__icon ariaLabel" data-position="north" aria-label="${window.scribli.languages.min}${updateHotkeyAfterTip(window.scribli.config.keymap.general.closeTab.custom)}"><svg><use xlink:href='#iconMin'></use></svg></span>
</div>
<div class="backlinkList fn__flex-1"></div>
<div class="block__icons">
    <div class="block__logo fn__flex-1 fn__pointer" data-type="mention">${window.scribli.languages.mentions}</div>
    <span class="counter listMCount" style="margin-left: 0;"></span>
    <span class="fn__space"></span>
    <input class="b3-text-field search__label fn__none fn__size200" placeholder="${window.scribli.languages.filterKeywordEnter}" />
    <span data-type="search" class="block__icon b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.filter}"><svg><use xlink:href='#iconFilter'></use></svg></span>
    <span class="fn__space"></span>
    <span data-type="mSort" data-sort="${backmentionSort}" class="block__icon b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.sort}"><svg><use xlink:href='#iconSort'></use></svg></span>
    <span class="fn__space"></span>
    <span data-type="mExpand" class="block__icon b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.expand}">
        <svg><use xlink:href="#iconExpand"></use></svg>
    </span>
    <span class="fn__space"></span>
    <span data-type="mCollapse" class="block__icon b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.collapse}">
        <svg><use xlink:href="#iconContract"></use></svg>
    </span>
    <span class="fn__space"></span>
    <span data-type="layout" class="block__icon b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.down}">
        <svg><use xlink:href="#iconDown"></use></svg>
    </span>
</div>
<div class="backlinkMList fn__flex-1"></div>`;

        this.inputsElement = this.element.querySelectorAll("input");
        this.inputsElement.forEach((item, index) => {
            item.setAttribute("aria-label", index ? window.scribli.languages.mentions : window.scribli.languages.backlinks);
            item.addEventListener("blur", (event: KeyboardEvent) => {
                const inputElement = event.target as HTMLInputElement;
                inputElement.classList.add("fn__none");
                const filterIconElement = inputElement.nextElementSibling;
                if (inputElement.value) {
                    filterIconElement.classList.add("block__icon--active");
                    filterIconElement.setAttribute("aria-label", window.scribli.languages.filter + " " + inputElement.value);
                } else {
                    filterIconElement.classList.remove("block__icon--active");
                    filterIconElement.setAttribute("aria-label", window.scribli.languages.filter);
                }
            });
            item.addEventListener("keydown", (event: KeyboardEvent) => {
                if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Enter") {
                    this.searchBacklinks();
                } else {
                    item.value = item.dataset.applied || "";
                    (item.nextElementSibling as HTMLElement).focus();
                }
            });
        });
        this.tree = new Tree({
            element: this.element.querySelector(".backlinkList") as HTMLElement,
            data: null,
            click: (element) => {
                this.toggleItem(element, false);
                this.setFocus();
                this.mTree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            ctrlClick: (element) => {
                openFileById({
                    app: options.app,
                    id: element.getAttribute("data-node-id"),
                    action: [Constants.CB_GET_CONTEXT]
                });
                this.mTree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            altClick(element) {
                openFileById({
                    app: options.app,
                    id: element.getAttribute("data-node-id"),
                    position: "right",
                    action: [Constants.CB_GET_FOCUS, Constants.CB_GET_CONTEXT]
                });
                this.mTree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            shiftClick(element) {
                openFileById({
                    app: options.app,
                    id: element.getAttribute("data-node-id"),
                    position: "bottom",
                    action: [Constants.CB_GET_FOCUS, Constants.CB_GET_CONTEXT]
                });
                this.mTree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            toggleClick: (liElement) => {
                this.toggleItem(liElement, false);
                this.setFocus();
                this.mTree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            }
        });
        this.mTree = new Tree({
            element: this.element.querySelector(".backlinkMList") as HTMLElement,
            data: null,
            click: (element) => {
                this.toggleItem(element, true);
                this.setFocus();
                this.tree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            ctrlClick(element) {
                openFileById({
                    app: options.app,
                    id: element.getAttribute("data-node-id"),
                    action: [Constants.CB_GET_CONTEXT]
                });
                this.tree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            altClick(element) {
                openFileById({
                    app: options.app,
                    id: element.getAttribute("data-node-id"),
                    position: "right",
                    action: [Constants.CB_GET_FOCUS, Constants.CB_GET_CONTEXT]
                });
                this.tree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            shiftClick(element) {
                openFileById({
                    app: options.app,
                    id: element.getAttribute("data-node-id"),
                    position: "bottom",
                    action: [Constants.CB_GET_FOCUS, Constants.CB_GET_CONTEXT]
                });
                this.tree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            toggleClick: (liElement) => {
                this.toggleItem(liElement, true);
                this.setFocus();
                this.tree.element.querySelector(".b3-list-item--focus")?.classList.remove("b3-list-item--focus");
            },
            blockExtHTML: `<span class="b3-list-item__action b3-tooltips b3-tooltips__nw" aria-label="${window.scribli.languages.more}"><svg><use xlink:href="#iconMore"></use></svg></span>`
        });
        this.tree.element.addEventListener("scroll", () => {
            this.tree.element.querySelectorAll(".protyle-gutters").forEach(item => {
                item.classList.add("fn__none");
                item.innerHTML = "";
            });
            this.tree.element.querySelectorAll(".protyle-wysiwyg--hl").forEach((hlItem) => {
                hlItem.classList.remove("protyle-wysiwyg--hl");
            });
        });
        this.mTree.element.addEventListener("scroll", () => {
            this.mTree.element.querySelectorAll(".protyle-gutters").forEach(item => {
                item.classList.add("fn__none");
                item.innerHTML = "";
            });
            this.mTree.element.querySelectorAll(".protyle-wysiwyg--hl").forEach((hlItem) => {
                hlItem.classList.remove("protyle-wysiwyg--hl");
            });
        });
        this.element.querySelector('[data-type="collapse"]').addEventListener("click", () => {
            this.collapsePreviews(this.tree);
        });
        this.element.querySelector('[data-type="expand"]').addEventListener("click", () => {
            Array.from(this.tree.element.firstElementChild.children).forEach((item: HTMLElement) => {
                if (item.tagName === "LI" && !item.querySelector(".b3-list-item__arrow--open")) {
                    this.toggleItem(item, false);
                }
            });
        });
        this.element.addEventListener("click", (event) => {
            this.setFocus();
            let target = event.target as HTMLElement;
            while (target && !target.isEqualNode(this.element)) {
                if ((target.classList.contains("block__icon") || target.classList.contains("block__logo")) &&
                    target.parentElement.parentElement === this.element) {
                    const type = target.getAttribute("data-type");
                    switch (type) {
                        case "refresh":
                            this.refresh();
                            event.stopPropagation();
                            break;
                        case "mExpand":
                            Array.from(this.mTree.element.firstElementChild.children).forEach((item: HTMLElement) => {
                                if (item.tagName === "LI" && !item.querySelector(".b3-list-item__arrow--open")) {
                                    this.toggleItem(item, true);
                                }
                            });
                            event.stopPropagation();
                            break;
                        case "mCollapse":
                            this.collapsePreviews(this.mTree);
                            event.stopPropagation();
                            break;
                        case "min":
                            getDockByType("backlink").toggleModel("backlink", false, true);
                            event.stopPropagation();
                            break;
                        case "search":
                            target.previousElementSibling.classList.remove("fn__none");
                            (target.previousElementSibling as HTMLInputElement).select();
                            event.stopPropagation();
                            break;
                        case "sort":
                        case "mSort":
                            this.showSortMenu(type, target.getAttribute("data-sort"));
                            window.scribli.menus.menu.popup({x: event.clientX, y: event.clientY});
                            event.stopPropagation();
                            break;
                        case "layout":
                            this.setLayout(target);
                            event.stopPropagation();
                            break;
                        case "mention":
                            this.setLayout(target.parentElement.querySelector('[data-type="layout"]'));
                            event.stopPropagation();
                            break;
                    }
                }
                target = target.parentElement;
            }
        });

        this.searchBacklinks(true);
    }

    private handelCallback() {
        if (this.type === "local") {
            fetchPost("/api/block/checkBlockExist", {id: this.blockId}, existResponse => {
                if (!existResponse.data) {
                    this.parent.parent.removeTab(this.parent.id);
                }
            });
        }
    }

    private handleMsgCallback(data: IWebSocketData) {
        if (data && this.type === "local") {
            switch (data.cmd) {
                case "rename":
                    if (this.rootId === data.data.id) {
                        this.parent.updateTitle(getDocDisplayName(data.data.title, data.data.empty));
                    }
                    break;
                case "closeBox":
                case "removeBox":
                    if (this.notebookId === data.data.box && this.type === "local") {
                        this.parent.parent.removeTab(this.parent.id);
                    }
                    break;
                case "removeDoc":
                    if (data.data.ids.includes(this.rootId) && this.type === "local") {
                        this.parent.parent.removeTab(this.parent.id);
                    }
                    break;
            }
        }
    }

    private setLayout(element: HTMLElement) {
        if (this.mTree.element.style.flex) {
            if (this.mTree.element.style.height === "0px") {
                this.tree.element.classList.remove("fn__none");
                this.mTree.element.removeAttribute("style");
                element.setAttribute("aria-label", window.scribli.languages.up);
                element.querySelector("use").setAttribute("xlink:href", "#iconUp");
            } else {
                this.tree.element.classList.remove("fn__none");
                this.mTree.element.removeAttribute("style");
                element.setAttribute("aria-label", window.scribli.languages.down);
                element.querySelector("use").setAttribute("xlink:href", "#iconDown");
            }
        } else {
            if (element.getAttribute("aria-label") === window.scribli.languages.down) {
                this.tree.element.classList.remove("fn__none");
                this.mTree.element.setAttribute("style", "flex:none;height:0px");
                element.setAttribute("aria-label", window.scribli.languages.up);
                element.querySelector("use").setAttribute("xlink:href", "#iconUp");
            } else {
                this.tree.element.classList.add("fn__none");
                this.mTree.element.setAttribute("style", `flex:none;height:${this.element.clientHeight - this.tree.element.previousElementSibling.clientHeight * 2}px`);
                element.setAttribute("aria-label", window.scribli.languages.down);
                element.querySelector("use").setAttribute("xlink:href", "#iconDown");
            }
        }
        this.tree.element.dispatchEvent(new CustomEvent("scroll"));
        this.mTree.element.dispatchEvent(new CustomEvent("scroll"));
    }

    private setFocus() {
        if (this.type === "local") {
            setPanelFocus(this.element.parentElement.parentElement);
        } else {
            setPanelFocus(this.element);
        }
    }

    private showSortMenu(type: string, sort: string) {
        const clickEvent = (currentSort: string) => {
            (type === "sort" ? this.tree : this.mTree).element.previousElementSibling.querySelector(`[data-type="${type}"]`).setAttribute("data-sort", currentSort);
            const sortValue = parseInt(currentSort);
            if (type === "sort") {
                window.scribli.config.editor.backlinkSort = sortValue;
            } else {
                window.scribli.config.editor.backmentionSort = sortValue;
            }
            fetchPost("/api/setting/setEditor", window.scribli.config.editor, (response) => {
                window.scribli.config.editor = response.data;
            });
            this.searchBacklinks();
        };
        window.scribli.menus.menu.remove();
        window.scribli.menus.menu.append(new MenuItem({
            icon: sort === "0" ? "iconSelect" : undefined,
            label: window.scribli.languages.fileNameASC,
            click: () => {
                clickEvent("0");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            icon: sort === "1" ? "iconSelect" : undefined,
            label: window.scribli.languages.fileNameDESC,
            click: () => {
                clickEvent("1");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            icon: sort === "4" ? "iconSelect" : undefined,
            label: window.scribli.languages.fileNameNatASC,
            click: () => {
                clickEvent("4");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            icon: sort === "5" ? "iconSelect" : undefined,
            label: window.scribli.languages.fileNameNatDESC,
            click: () => {
                clickEvent("5");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({type: "separator"}).element);
        window.scribli.menus.menu.append(new MenuItem({
            icon: sort === "9" ? "iconSelect" : undefined,
            label: window.scribli.languages.createdASC,
            click: () => {
                clickEvent("9");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            icon: sort === "10" ? "iconSelect" : undefined,
            label: window.scribli.languages.createdDESC,
            click: () => {
                clickEvent("10");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            icon: sort === "2" ? "iconSelect" : undefined,
            label: window.scribli.languages.modifiedASC,
            click: () => {
                clickEvent("2");
            }
        }).element);
        window.scribli.menus.menu.append(new MenuItem({
            icon: sort === "3" ? "iconSelect" : undefined,
            label: window.scribli.languages.modifiedDESC,
            click: () => {
                clickEvent("3");
            }
        }).element);
    }

    private collapsePreviews(tree: Tree) {
        tree.element.querySelectorAll<HTMLElement>(":scope > ul > li[data-node-id]").forEach(row => {
            this.pendingPreviews.delete(row);
            row.querySelector(".b3-list-item__arrow")?.removeAttribute("disabled");
            if (row.querySelector(".b3-list-item__arrow--open")) this.toggleItem(row, tree === this.mTree);
        });
    }

    private toggleItem(liElement: HTMLElement, isMention: boolean) {
        const svgElement = liElement.firstElementChild?.firstElementChild;
        if (!svgElement || svgElement.getAttribute("disabled")) {
            return;
        }
        svgElement.setAttribute("disabled", "disabled");
        const docId = liElement.getAttribute("data-node-id");
        if (svgElement.classList.contains("b3-list-item__arrow--open")) {
            svgElement.classList.remove("b3-list-item__arrow--open");
            this.editors.find((item, index) => {
                if (item.protyle.block.rootID === docId && liElement.nextElementSibling && item.protyle.element === liElement.nextElementSibling) {
                    item.destroy();
                    this.editors.splice(index, 1);
                    liElement.nextElementSibling.remove();
                    return true;
                }
            });
            svgElement.removeAttribute("disabled");
        } else {
            const keyword = this.inputsElement[isMention ? 1 : 0].dataset.applied || "";
            const defID = this.blockId;
            const request = Symbol();
            this.pendingPreviews.set(liElement, request);
            void fetchPostStrict(isMention ? "/api/ref/getBackmentionDoc" : "/api/ref/getBacklinkDoc", {
                defID,
                refTreeID: docId,
                highlight: !isSupportCSSHL(),
                keyword,
            }, (response) => {
                if (this.pendingPreviews.get(liElement) !== request || !liElement.isConnected || defID !== this.blockId) return;
                svgElement.classList.add("b3-list-item__arrow--open");
                const editorElement = document.createElement("div");
                editorElement.style.minHeight = "auto";
                editorElement.setAttribute("data-defid", this.blockId);
                editorElement.setAttribute("data-ismention", isMention ? "true" : "false");
                liElement.after(editorElement);
                const editor = new Protyle(this.app, editorElement, {
                    blockId: docId,
                    click: {
                        preventInsetEmptyBlock: true
                    },
                    backlinkData: isMention ? response.data.backmentions : response.data.backlinks,
                    render: {
                        background: false,
                        gutter: true,
                        scroll: false,
                        breadcrumb: false,
                    }
                });
                editor.protyle.notebookId = liElement.getAttribute("data-notebook-id");
                searchMarkRender(editor.protyle, response.data.keywords);
                this.editors.push(editor);
            }).catch(() => {
                // The request already reported the error. Leave the row available for another attempt.
            }).finally(() => {
                if (this.pendingPreviews.get(liElement) === request) {
                    this.pendingPreviews.delete(liElement);
                    svgElement.removeAttribute("disabled");
                }
            });
        }
    }

    public switchDocument(blockId: string, notebookId: string) {
        if (this.blockId) this.saveStatus();
        this.collapsePreviews(this.tree);
        this.collapsePreviews(this.mTree);
        this.tree.updateData([]);
        this.mTree.updateData([]);
        this.element.querySelectorAll(".listCount, .listMCount").forEach(count => count.classList.add("fn__none"));
        this.blockId = blockId;
        this.notebookId = notebookId;
        this.tree.element.previousElementSibling.querySelector('[data-type="sort"]').setAttribute("data-sort",
            String(this.status[blockId]?.sort ?? window.scribli.config.editor.backlinkSort));
        this.mTree.element.previousElementSibling.querySelector('[data-type="mSort"]').setAttribute("data-sort",
            String(this.status[blockId]?.mSort ?? window.scribli.config.editor.backmentionSort));
        this.searchBacklinks(true);
    }

    public refresh() {
        if (!this.blockId) return;
        refreshDock(this.element, "/api/ref/refreshBacklink", {
            id: this.blockId,
        }, () => {
            this.searchBacklinks();
        }, () => this.refresh());
    }

    private searchBacklinks(init = false) {
        let notebookId = this.notebookId;
        if (!notebookId && this.rootId) {
            getAllModels().editor.some(item => {
                if (item.editor.protyle.block.rootID === this.rootId) {
                    notebookId = item.editor.protyle.notebookId;
                    return true;
                }
            });
        }
        const param: IObject = {
            sort: parseInt(this.tree.element.previousElementSibling.querySelector('[data-type="sort"]').getAttribute("data-sort")).toString(),
            mSort: parseInt(this.mTree.element.previousElementSibling.querySelector('[data-type="mSort"]').getAttribute("data-sort")).toString(),
            k: this.inputsElement[0].value,
            mk: this.inputsElement[1].value,
            id: this.blockId,
        };
        if (isEncryptedBox(notebookId)) {
            param.notebook = notebookId;
        }
        refreshDock(this.element, "/api/ref/getBacklink2", param, response => {
            if (this.blockId !== param.id) return;
            if (!init) {
                this.saveStatus();
            }
            this.render(response.data);
        }, () => this.searchBacklinks(init));
    }

    public saveStatus() {
        this.status[this.blockId] = {
            sort: parseInt(this.tree.element.previousElementSibling.querySelector('[data-type="sort"]').getAttribute("data-sort")),
            mSort: parseInt(this.mTree.element.previousElementSibling.querySelector('[data-type="mSort"]').getAttribute("data-sort")),
            scrollTop: this.tree.element.scrollTop,
            mScrollTop: this.mTree.element.scrollTop,
            backlinkOpenIds: [],
            backlinkMOpenIds: [],
            backlinkMStatus: 3
        };
        this.tree.element.querySelectorAll(".b3-list-item__arrow--open").forEach(item => {
            this.status[this.blockId].backlinkOpenIds.push(item.parentElement.parentElement.getAttribute("data-node-id"));
        });
        this.mTree.element.querySelectorAll(".b3-list-item__arrow--open").forEach(item => {
            this.status[this.blockId].backlinkMOpenIds.push(item.parentElement.parentElement.getAttribute("data-node-id"));
        });
        if (this.mTree.element.style.flex) {
            if (this.mTree.element.style.height === "0px") {
                this.status[this.blockId].backlinkMStatus = 3;
            } else {
                this.status[this.blockId].backlinkMStatus = 0;
            }
        } else {
            if (this.mTree.element.previousElementSibling.querySelector('[data-type="layout"]').getAttribute("aria-label") === window.scribli.languages.down) {
                this.status[this.blockId].backlinkMStatus = 1;
            } else {
                this.status[this.blockId].backlinkMStatus = 2;
            }
        }
    }

    public render(data: {
        box: string,
        backlinks: IBlockTree[],
        backmentions: IBlockTree[],
        linkRefsCount: number,
        mentionsCount: number,
        k: string,
        mk: string
    }) {
        if (!data) {
            data = {
                box: "",
                backlinks: [],
                backmentions: [],
                linkRefsCount: 0,
                mentionsCount: 0,
                k: "",
                mk: ""
            };
        }

        this.editors.forEach(item => {
            item.destroy();
        });
        this.editors = [];
        this.notebookId = data.box;
        this.inputsElement[0].dataset.applied = data.k || "";
        this.inputsElement[1].dataset.applied = data.mk || "";
        this.tree.updateData(data.backlinks);
        this.mTree.updateData(data.backmentions);

        const countElement = this.element.querySelector(".listCount");
        if (data.linkRefsCount === 0) {
            countElement.classList.add("fn__none");
        } else {
            countElement.classList.remove("fn__none");
            countElement.textContent = data.linkRefsCount.toString();
        }
        const mCountElement = this.element.querySelector(".listMCount");
        if (data.mentionsCount === 0) {
            mCountElement.classList.add("fn__none");
        } else {
            mCountElement.classList.remove("fn__none");
            mCountElement.textContent = data.mentionsCount.toString();
        }

        if (!this.status[this.blockId]) {
            this.status[this.blockId] = {
                sort: window.scribli.config.editor.backlinkSort,
                mSort: window.scribli.config.editor.backmentionSort,
                scrollTop: 0,
                mScrollTop: 0,
                backlinkOpenIds: [],
                backlinkMOpenIds: [],
                backlinkMStatus: 3
            };
            if (data.mentionsCount === 0 || window.scribli.config.editor.backmentionExpandCount === -1) {
                this.status[this.blockId].backlinkMStatus = 3;
            } else {
                Array.from({length: window.scribli.config.editor.backmentionExpandCount}).forEach((item, index) => {
                    if (data.backmentions[index]) {
                        this.status[this.blockId].backlinkMOpenIds.push(data.backmentions[index].id);
                    }
                });
                if (data.mentionsCount === 0) {
                    this.status[this.blockId].backlinkMStatus = 3;
                } else {
                    if (data.linkRefsCount === 0) {
                        this.status[this.blockId].backlinkMStatus = 0;
                    } else {
                        this.status[this.blockId].backlinkMStatus = 1;
                    }
                }
            }
            if (data.linkRefsCount > 0) {
                Array.from({length: window.scribli.config.editor.backlinkExpandCount}).forEach((item, index) => {
                    if (data.backlinks[index]) {
                        this.status[this.blockId].backlinkOpenIds.push(data.backlinks[index].id);
                    }
                });
            }
        }

        // restore status
        this.status[this.blockId].backlinkOpenIds.forEach(item => {
            const liElement = this.tree.element.querySelector(`.b3-list-item[data-node-id="${item}"]`) as HTMLElement;
            if (liElement) {
                this.toggleItem(liElement, false);
            }
        });
        this.status[this.blockId].backlinkMOpenIds.forEach(item => {
            const liElement = this.mTree.element.querySelector(`.b3-list-item[data-node-id="${item}"]`) as HTMLElement;
            if (liElement) {
                this.toggleItem(liElement, true);
            }
        });
        const layoutElement = this.mTree.element.previousElementSibling.querySelector('[data-type="layout"]');
        if (this.status[this.blockId].backlinkMStatus === 2 || this.status[this.blockId].backlinkMStatus === 1) {
            this.tree.element.classList.remove("fn__none");
            this.mTree.element.removeAttribute("style");
            if (this.status[this.blockId].backlinkMStatus === 1) {
                layoutElement.setAttribute("aria-label", window.scribli.languages.down);
                layoutElement.querySelector("use").setAttribute("xlink:href", "#iconDown");
            } else {
                layoutElement.setAttribute("aria-label", window.scribli.languages.up);
                layoutElement.querySelector("use").setAttribute("xlink:href", "#iconUp");
            }
        } else if (this.status[this.blockId].backlinkMStatus === 3) {
            this.tree.element.classList.remove("fn__none");
            this.mTree.element.setAttribute("style", "flex:none;height:0px");
            layoutElement.setAttribute("aria-label", window.scribli.languages.up);
            layoutElement.querySelector("use").setAttribute("xlink:href", "#iconUp");
        } else {
            this.tree.element.classList.add("fn__none");
            this.mTree.element.setAttribute("style", `flex:none;height:${this.element.clientHeight - this.tree.element.previousElementSibling.clientHeight * 2}px`);
            layoutElement.setAttribute("aria-label", window.scribli.languages.down);
            layoutElement.querySelector("use").setAttribute("xlink:href", "#iconDown");
        }
        this.tree.element.previousElementSibling.querySelector('[data-type="sort"]').setAttribute("data-sort", this.status[this.blockId].sort.toString());
        this.mTree.element.previousElementSibling.querySelector('[data-type="mSort"]').setAttribute("data-sort", this.status[this.blockId].mSort.toString());

        setTimeout(() => {
            this.tree.element.scrollTop = this.status[this.blockId].scrollTop;
            this.mTree.element.scrollTop = this.status[this.blockId].mScrollTop;
        }, Constants.TIMEOUT_LOAD);
    }
}
