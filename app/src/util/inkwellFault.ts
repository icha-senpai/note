import {Constants} from "../constants";
import {Dialog} from "../dialog";
import {forceQuit} from "../dialog/processSystem";
import {isBrowser, isInkwellInContainer, isMobile} from "./functions";

export const inkwellError = () => {
    if (document.querySelector("#errorLog")) {
        return;
    }
    const title = `💔 ${window.scribli.languages.inkwellFault0} <small>v${Constants.SCRIBLI_VERSION}</small>`;
    const content = `<div class="b3-dialog__content">
    <div>${window.scribli.languages.inkwellFault1}</div>
    <div class="fn__hr"></div>
    <div><strong>${window.scribli.languages.inkwellFault3}</strong></div>
    <div class="fn__hr"></div>
    <ol class="fn__list">
    ${(isInkwellInContainer()
        ? [
            [window.scribli.languages.inkwellFault4, window.scribli.languages.inkwellFault5],
            [window.scribli.languages.inkwellFault6, window.scribli.languages.inkwellFault7],
        ]
        : [
            [window.scribli.languages.inkwellFault6, window.scribli.languages.inkwellFault8],
            [window.scribli.languages.inkwellFault9, window.scribli.languages.inkwellFault10],
        ]
    ).map(([tipTitle, tipDesc]) => `<li><strong>${tipTitle}</strong><div class="fn__hr"></div><div>${tipDesc}</div><div class="fn__hr"></div></li>`).join("")}
    </ol>
    <div class="ft__on-surface">${window.scribli.languages.inkwellFault2}</div>
</div>
${isBrowser() ? "" : `<div class="b3-dialog__action">
    <button class="b3-button">${window.scribli.languages.safeQuit}</button>
</div>`}`;
    const dialog = new Dialog({
        disableClose: true,
        title: title,
        width: isMobile() ? "92vw" : "560px",
        content,
    });
    dialog.element.id = "errorLog";
    dialog.element.setAttribute("data-key", Constants.DIALOG_INKWELLFAULT);
    const btnsElement = dialog.element.querySelectorAll(".b3-button");
    const btn = btnsElement[0];
    if (btn) {
        btn.addEventListener("click", () => {
            dialog.destroy();
            forceQuit();
        });
    }
};
