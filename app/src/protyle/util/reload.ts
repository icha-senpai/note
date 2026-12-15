import {addLoading, removeLoading} from "../ui/initUI";
import {fetchPost} from "../../util/fetch";
import {getDocByScroll, saveScroll} from "../scroll/saveScroll";
import {renderBacklink} from "../wysiwyg/renderBacklink";
import {hasClosestByClassName} from "./hasClosest";
import {preventScroll} from "../scroll/preventScroll";
import {isSupportCSSHL, searchMarkRender} from "../render/searchMarkRender";
import {restoreLuteMarkdownSyntax} from "./paste";
import {hasPausedWrites} from "./transactionQueue";

export const reloadProtyle = (protyle: IProtyle, focus: boolean, updateReadonly?: boolean, afterReload?: () => void) => {
    if (hasPausedWrites(protyle) && !afterReload) return;
    if (!protyle.preview.element.classList.contains("fn__none")) {
        protyle.preview.render(protyle);
        removeLoading(protyle);
        afterReload?.();
        return;
    }
    if (window.scribli.config.editor.displayBookmarkIcon) {
        protyle.wysiwyg.element.classList.add("protyle-wysiwyg--attr");
    } else {
        protyle.wysiwyg.element.classList.remove("protyle-wysiwyg--attr");
    }
    if (window.scribli.config.editor.rtl) {
        protyle.element.classList.add("rtl");
    } else {
        protyle.element.classList.remove("rtl");
    }
    if (protyle.title) {
        protyle.title.element.removeAttribute("data-render");
        protyle.title.element.setAttribute("spellcheck", window.scribli.config.editor.spellcheck.toString());
        if (window.scribli.config.editor.displayBookmarkIcon) {
            protyle.title.element.classList.add("protyle-wysiwyg--attr");
        } else {
            protyle.title.element.classList.remove("protyle-wysiwyg--attr");
        }
    }
    protyle.lute.SetProtyleMarkNetImg(window.scribli.config.editor.displayNetImgMark);
    protyle.lute.SetSpellcheck(window.scribli.config.editor.spellcheck);
    restoreLuteMarkdownSyntax(protyle);
    protyle.lute.SetGFMStrikethrough1(false);
    addLoading(protyle);
    if (protyle.options.backlinkData) {
        const isMention = protyle.element.getAttribute("data-ismention") === "true";
        const tabElement = hasClosestByClassName(protyle.element, "sy__backlink");
        if (tabElement) {
            const inputsElement = tabElement.querySelectorAll(".b3-text-field") as NodeListOf<HTMLInputElement>;
            const keyword = isMention ? inputsElement[1].value : inputsElement[0].value;
            fetchPost(isMention ? "/api/ref/getBackmentionDoc" : "/api/ref/getBacklinkDoc", {
                defID: protyle.element.getAttribute("data-defid"),
                refTreeID: protyle.block.rootID,
                highlight: !isSupportCSSHL(),
                keyword,
            }, response => {
                protyle.options.backlinkData = isMention ? response.data.backmentions : response.data.backlinks;
                renderBacklink(protyle, protyle.options.backlinkData);
                afterReload?.();
                searchMarkRender(protyle, response.data.keywords);
            });
        }
    } else {
        preventScroll(protyle);
        getDocByScroll({
            protyle,
            focus,
            // Optimistic moves can leave both visible boundary IDs in the wrong note.
            scrollAttr: afterReload ? undefined : saveScroll(protyle, true) as IScrollAttr,
            updateReadonly,
            cb(keys) {
                afterReload?.();
                if (protyle.query?.key) {
                    searchMarkRender(protyle, keys, protyle.highlight.rangeIndex);
                }
            }
        });
    }
};
