import {genUUID} from "../util/genID";
import {moveResize} from "./moveResize";
import {isMobile} from "../util/functions";
import {isNotCtrl} from "../protyle/util/compatibility";
import {Protyle} from "../protyle";
import {Constants} from "../constants";

export class Dialog {
    private destroyCallback: (options?: IObject) => void;
    public element: HTMLElement;
    private id: string;
    private disableClose: boolean;
    private beforeDismiss?: () => boolean;
    private closing = false;
    public editors: { [key: string]: Protyle };
    public data: any;
    private resizeCallback: (type: string) => void;

    constructor(options: {
        positionId?: string,
        title?: string,
        transparent?: boolean,
        content: string,
        width?: string,
        height?: string,
        destroyCallback?: (options?: IObject) => void,
        disableClose?: boolean,
        beforeDismiss?: () => boolean,
        hideCloseIcon?: boolean,
        disableAnimation?: boolean,
        resizeCallback?: (type: string) => void,
        containerClassName?: string
    }) {
        this.resizeCallback = options.resizeCallback;
        this.disableClose = options.disableClose;
        this.beforeDismiss = options.beforeDismiss;
        this.id = genUUID();
        window.scribli.dialogs.push(this);
        this.destroyCallback = options.destroyCallback;
        this.element = document.createElement("div") as HTMLElement;
        let left;
        let top;
        if (!isMobile() && options.positionId) {
            const dialogPosition = window.scribli.storage[Constants.LOCAL_DIALOGPOSITION][options.positionId];
            if (dialogPosition) {
                if (dialogPosition.left + dialogPosition.width + 34 <= window.innerWidth &&
                    dialogPosition.top + dialogPosition.height <= window.innerHeight) {
                    left = dialogPosition.left + "px";
                    top = dialogPosition.top + "px";
                    options.width = dialogPosition.width + "px";
                    options.height = dialogPosition.height + "px";
                }
            }
        }
        this.element.innerHTML = `<div class="b3-dialog" style="z-index: ${++window.scribli.zIndex};${typeof left === "string" ? "display:block" : ""}">
<div class="b3-dialog__scrim"${options.transparent ? ' style="background-color:transparent"' : ""}></div>
<div class="b3-dialog__container ${options.containerClassName || ""}" style="width:${options.width || "auto"};height:${options.height || "auto"};
left:${left || "auto"};top:${top || "auto"}">
  <svg class="b3-dialog__close${(!isMobile() || this.disableClose || options.hideCloseIcon) ? " fn__none" : ""}"><use xlink:href="#iconCloseRound"></use></svg>
  <div class="resize__move b3-dialog__header${options.title ? "" : " fn__none"}" ${(isMobile() &&options.title) ? 'style="padding-right: 38px;"' : ""} onselectstart="return false;">${options.title || ""}</div>
  <div class="b3-dialog__body">${options.content}</div>
  <div class="resize__rd"></div><div class="resize__ld"></div><div class="resize__lt"></div><div class="resize__rt"></div><div class="resize__r"></div><div class="resize__d"></div><div class="resize__t"></div><div class="resize__l"></div>
</div></div>`;

        this.element.querySelector(".b3-dialog__scrim").addEventListener("click", (event) => {
            this.dismiss();
            event.preventDefault();
            event.stopPropagation();
        });
        if (!this.disableClose) {
            this.element.querySelector(".b3-dialog__close").addEventListener("click", (event) => {
                this.dismiss();
                event.preventDefault();
                event.stopPropagation();
            });
        }
        document.body.append(this.element);
        if (options.disableAnimation) {
            this.element.classList.add("b3-dialog--open");
        } else {
            setTimeout(() => {
                if (!this.closing) this.element.classList.add("b3-dialog--open");
            }, Constants.TIMEOUT_OPENDIALOG);
        }
        moveResize(this.element.querySelector(".b3-dialog__container"), options.resizeCallback);
    }

    public resize() {
        if (this.resizeCallback) {
            const containerElement = this.element.querySelector(".b3-dialog__container") as HTMLElement;
            if (containerElement && containerElement.style.maxWidth !== "none") {
                this.resizeCallback("l");
            }
        }
    }

    public setCloseDisabled(disabled: boolean) {
        this.disableClose = disabled;
    }

    public static dismissTop() {
        const top = window.scribli.dialogs.slice().reverse().find(dialog => !dialog.closing);
        if (!top) return false;
        top.dismiss();
        return true;
    }

    private dismiss() {
        if (!this.disableClose && !this.closing && this.beforeDismiss?.() !== false) this.destroy();
    }

    public destroy(options?: IObject) {
        if (this.closing) return;
        this.closing = true;
        this.element.inert = true;
        this.element.setAttribute("aria-hidden", "true");
        this.element.style.pointerEvents = "none";
        this.element.classList.remove("b3-dialog--open");
        // A menu opened during the closing animation belongs to the next interaction.
        const menu = window.scribli.menus.menu;
        const menuLayer = Number(menu.element.style.zIndex);
        const dialogLayer = Number(this.element.querySelector<HTMLElement>(".b3-dialog").style.zIndex);
        setTimeout(() => {
            if (dialogLayer < menuLayer && menuLayer === Number(menu.element.style.zIndex)) {
                menu.remove();
            }
            this.element.remove();
            if (this.destroyCallback) {
                this.destroyCallback(options);
            }
            window.scribli.dialogs.find((item, index) => {
                if (item.id === this.id) {
                    window.scribli.dialogs.splice(index, 1);
                    return true;
                }
            });
            // 
            if (!window.scribli.dialogs.length && !document.querySelector(".fullscreen")) {
                document.getElementById("drag")?.classList.remove("fn__hidden");
            }
        }, Constants.TIMEOUT_DBLCLICK);
    }

    public bindInput(inputElement: HTMLInputElement | HTMLTextAreaElement, enterEvent?: () => void, bindEnter = true) {
        inputElement.focus();
        let timeStamp: number;
        inputElement.addEventListener("keydown", (event: KeyboardEvent) => {
            if (event.isComposing) {
                event.preventDefault();
                return;
            }
            if (event.key === "Escape" && !event.repeat) {
                this.destroy();
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if (!event.shiftKey && isNotCtrl(event) && event.key === "Enter" && enterEvent && bindEnter && !event.repeat) {
                if (timeStamp && event.timeStamp - timeStamp < Constants.TIMEOUT_INPUT) {
                    return;
                }
                timeStamp = event.timeStamp;
                enterEvent();
                event.preventDefault();
                event.stopPropagation();
            }
        });
    }
}
