import {Constants} from "../constants";
import {getAllModels} from "../layout/getAll";
import {pathPosix} from "../util/pathName";
import * as dayjs from "dayjs";
import {escapeAttr} from "../util/escape";

export const renderAssetsPreview = (pathString: string) => {
    if (!pathString) {
        return "";
    }
    const type = pathPosix().extname(pathString).toLowerCase();
    if (Constants.SCRIBLI_ASSETS_IMAGE.includes(type)) {
        return `<img style="max-height: 100%" src="${pathString}">`;
    } else if (Constants.SCRIBLI_ASSETS_AUDIO.includes(type)) {
        return `<audio style="max-width: 100%" controls="controls" src="${pathString}"></audio>`;
    } else if (Constants.SCRIBLI_ASSETS_VIDEO.includes(type)) {
        return `<video style="max-width: 100%" controls="controls" src="${pathString}"></video>`;
    } else {
        return pathString;
    }
};

export const pdfResize = () => {
    getAllModels().asset.forEach(item => {
        const pdfInstance = item.pdfObject;
        if (!pdfInstance) {
            return;
        }
        const {pdfDocument, pdfViewer} = pdfInstance;
        if (!pdfDocument) {
            return;
        }
        // 
        const pdfViewerElement = item.element.querySelector("#viewerContainer");
        if (pdfViewerElement.clientHeight === 0) {
            return;
        }
        if (pdfViewerElement) {
            // 
            const scrollTop = pdfViewerElement.getAttribute("data-scrolltop");
            if (scrollTop) {
                pdfViewerElement.scrollTo(0, parseInt(scrollTop));
                pdfViewerElement.removeAttribute("data-scrolltop");
            }
        }
        const currentScaleValue = pdfViewer.currentScaleValue;
        if (
            currentScaleValue === "auto" ||
            currentScaleValue === "page-fit" ||
            currentScaleValue === "page-width"
        ) {
            // Note: the scale is constant for 'page-actual'.
            pdfViewer.currentScaleValue = currentScaleValue;
        }
        pdfViewer.update();
    });
};

export const genAssetHTML = (type: string, pathString: string, imgName: string, linkName: string, maxWidth = 0) => {
    let html = "";
    if (Constants.SCRIBLI_ASSETS_AUDIO.includes(type)) {
        html = `<div data-node-id="${Lute.NewNodeID()}" data-type="NodeAudio" class="iframe" updated="${dayjs().format("YYYYMMDDHHmmss")}"><div class="iframe-content"><audio controls="controls" src="${pathString}"></audio>${Constants.ZWSP}</div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`;
    } else if (Constants.SCRIBLI_ASSETS_IMAGE.includes(type)) {
        let netHTML = "";
        if (!pathString.startsWith("assets/")) {
            netHTML = '<span class="img__net"><svg><use xlink:href="#iconGlobe"></use></svg></span>';
        }
        const style = !netHTML && Number.isInteger(maxWidth) && maxWidth > 0 && maxWidth <= 100 ?
            ` style="max-width: calc(${maxWidth}% - 8px);"` : "";
        html = `<span contenteditable="false" data-type="img" class="img"><span> </span><span${style}><span class="protyle-action protyle-icons"><span class="protyle-icon protyle-icon--only"><svg><use xlink:href="#iconMore"></use></svg></span></span><img src="${escapeAttr(pathString)}" data-src="${escapeAttr(pathString)}" alt="${escapeAttr(imgName)}" /><span class="protyle-action__drag"></span>${netHTML}<span class="protyle-action__title"></span></span><span> </span></span>`;
    } else if (Constants.SCRIBLI_ASSETS_VIDEO.includes(type)) {
        html = `<div data-node-id="${Lute.NewNodeID()}" data-type="NodeVideo" class="iframe" updated="${dayjs().format("YYYYMMDDHHmmss")}"><div class="iframe-content">${Constants.ZWSP}<video controls="controls" src="${pathString}"></video><span class="protyle-action__drag" contenteditable="false"></span></div><div class="protyle-attr" contenteditable="false">${Constants.ZWSP}</div></div>`;
    } else {
        html = `<span data-type="a" data-href="${pathString}">${linkName}</span>`;
    }
    return html;
};
