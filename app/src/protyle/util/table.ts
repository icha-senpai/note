import {updateTransaction} from "../wysiwyg/transaction";
import {focusBlock, focusByRange, focusByWbr, getSelectionOffset, getSelectionPosition,} from "./selection";
import {hasClosestBlock, hasClosestByClassName, hasClosestByTag} from "./hasClosest";
import {matchHotKey} from "./hotKey";
import {isNotCtrl} from "./compatibility";
import {scrollCenter} from "../../util/highlightById";
import {insertEmptyBlock} from "../../block/util";
import {removeBlock} from "../wysiwyg/remove";
import {hasNextSibling, hasPreviousSibling} from "../wysiwyg/getBlock";
import * as dayjs from "dayjs";
import {Dialog} from "../../dialog";
import {isMobile} from "../../util/functions";
import {escapeAttr, escapeHtml} from "../../util/escape";

const scrollToView = (nodeElement: Element, rowElement: HTMLElement, protyle: IProtyle) => {
    if (nodeElement.getAttribute("custom-pinthead") === "true") {
        const tableElement = nodeElement.querySelector("table");
        if (tableElement.clientHeight + tableElement.scrollTop < rowElement.offsetTop + rowElement.clientHeight) {
            tableElement.scrollTop = rowElement.offsetTop - tableElement.clientHeight + rowElement.clientHeight + 1;
        } else if (tableElement.scrollTop > rowElement.offsetTop - rowElement.clientHeight) {
            tableElement.scrollTop = rowElement.offsetTop - rowElement.clientHeight + 1;
        }
    } else {
        scrollCenter(protyle, rowElement);
    }
};

export const getColIndex = (cellElement: HTMLElement) => {
    let previousElement = cellElement.previousElementSibling;
    let index = 0;
    while (previousElement) {
        index++;
        previousElement = previousElement.previousElementSibling;
    }
    return index;
};

export const updateTableResizeHandle = (block: HTMLElement, cell: HTMLTableCellElement, clientX: number): void => {
    const table = block?.querySelector("table") as HTMLTableElement;
    const resize = block?.querySelector(".table__resize") as HTMLElement;
    const container = block?.firstElementChild as HTMLElement;
    const colgroup = table?.querySelector("colgroup");
    if (!block?.isConnected || !cell?.isConnected || !table || !resize?.parentElement || !container || !colgroup ||
        window.scribli.config.readonly || table.getAttribute("contenteditable") !== "true" ||
        cell.closest("table") !== table) {
        return;
    }
    const rect = cell.getBoundingClientRect();
    const right = rect.right - clientX > 0 && rect.right - clientX < 3;
    const left = clientX - rect.left > 0 && clientX - rect.left < 3 && !!cell.previousElementSibling;
    if (!right && !left) {
        return;
    }
    const tableHeight = colgroup.clientHeight;
    const caption = table.querySelector("caption");
    const captionHeight = caption && caption.style.captionSide !== "bottom" ? caption.clientHeight : 0;
    const offsetLeft = cell.offsetLeft;
    const offsetWidth = right ? cell.offsetWidth : 0;
    const scrollLeft = container.scrollLeft;
    const parentLeft = block.style.textAlign === "center" || block.style.textAlign === "right" ? `${table.offsetLeft}px` : "";
    const colIndex = String(getColIndex(cell) + (right ? cell.colSpan - 1 : -1));
    const position = offsetLeft + offsetWidth - 3;
    const style = `top:${captionHeight}px;height:${tableHeight}px;left: ${Math.round(position - scrollLeft)}px;display:block`;
    if (resize.parentElement.style.left !== parentLeft) {
        resize.parentElement.style.left = parentLeft;
    }
    if (resize.getAttribute("data-col-index") !== colIndex) {
        resize.setAttribute("data-col-index", colIndex);
    }
    if (resize.getAttribute("data-left") !== String(position)) {
        resize.setAttribute("data-left", String(position));
    }
    if (resize.getAttribute("style") !== style) {
        resize.setAttribute("style", style);
    }
};

const restoreTableRange = (protyle: IProtyle, range?: Range) => {
    const root = protyle.wysiwyg?.element;
    if (range && root?.isConnected && root.contains(range.startContainer) && root.contains(range.endContainer)) {
        focusByRange(range);
    }
};

export const setTableRowHeight = (protyle: IProtyle, nodeElement: Element, rowElement: HTMLTableRowElement,
                                  height: number, range?: Range): boolean => {
    const root = protyle.wysiwyg?.element;
    if (!Number.isInteger(height) || height < 0 || height > 10000 || protyle.disabled ||
        window.scribli.config.readonly || !root?.isConnected || !nodeElement?.isConnected || !rowElement?.isConnected ||
        !root.contains(nodeElement) || !nodeElement.contains(rowElement)) {
        return false;
    }
    const currentHeight = rowElement.style.height;
    if (height === 0 ? !currentHeight : currentHeight === `${height}px`) {
        return false;
    }
    const oldHTML = nodeElement.outerHTML;
    if (height === 0) {
        rowElement.style.removeProperty("height");
        if (!rowElement.getAttribute("style")?.trim()) {
            rowElement.removeAttribute("style");
        }
    } else {
        rowElement.style.height = `${height}px`;
    }
    updateTransaction(protyle, nodeElement, oldHTML);
    restoreTableRange(protyle, range);
    return true;
};

export const openTableRowHeightDialog = (protyle: IProtyle, nodeElement: Element,
                                         rowElement: HTMLTableRowElement, range?: Range) => {
    window.scribli.menus.menu.remove();
    const dialog = new Dialog({
        title: window.scribli.languages.tableRowHeight,
        width: isMobile() ? "92vw" : "520px",
        destroyCallback: () => restoreTableRange(protyle, range),
        content: `<div class="b3-dialog__content">
    <label>
        <div>${window.scribli.languages.tableRowHeight}</div>
        <div class="fn__hr"></div>
        <input class="b3-text-field fn__block" type="number" min="0" max="10000" step="1"
            aria-label="${window.scribli.languages.tableRowHeight}" aria-describedby="tableRowHeightTip">
    </label>
    <div id="tableRowHeightTip" class="ft__secondary">${window.scribli.languages.tableRowHeightTip}</div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>`,
    });
    const input = dialog.element.querySelector("input") as HTMLInputElement;
    const buttons = dialog.element.querySelectorAll("button");
    const savedHeight = rowElement.style.height;
    input.value = savedHeight.endsWith("px") ? String(Math.round(parseFloat(savedHeight))) : "";
    dialog.bindInput(input, () => buttons[1].click());
    input.select();
    buttons[0].addEventListener("click", () => dialog.destroy());
    buttons[1].addEventListener("click", () => {
        if (!input.checkValidity()) {
            input.reportValidity();
            return;
        }
        const height = input.value === "" ? 0 : Number(input.value);
        if (!Number.isInteger(height) || height < 0 || height > 10000) {
            input.reportValidity();
            return;
        }
        setTableRowHeight(protyle, nodeElement, rowElement, height, range);
        dialog.destroy();
    });
};

const goPreviousCell = (cellElement: HTMLElement, range: Range, isSelected = true) => {
    let previousElement = cellElement.previousElementSibling;
    if (!previousElement) {
        if (cellElement.parentElement.previousElementSibling) {
            previousElement = cellElement.parentElement.previousElementSibling.lastElementChild;
        } else if (cellElement.parentElement.parentElement.tagName === "TBODY" &&
            cellElement.parentElement.parentElement.previousElementSibling) {
            previousElement = cellElement.parentElement
                .parentElement.previousElementSibling.lastElementChild.lastElementChild;
        } else {
            previousElement = null;
        }
    }
    if (previousElement) {
        range.selectNodeContents(previousElement);
        if (!isSelected) {
            range.collapse(false);
        }
        focusByRange(range);
    }
    return previousElement;
};

export const setTableAlign = (protyle: IProtyle, cellElements: HTMLElement[], nodeElement: Element, type: string, range: Range) => {
    const tableElement = nodeElement.querySelector("table");
    const firstCell = cellElements?.[0];
    const row = firstCell?.parentElement as HTMLTableRowElement;
    if (!tableElement || !firstCell || !row || row.tagName !== "TR" || row.closest("table") !== tableElement) {
        return;
    }
    const selected = new Set(cellElements);
    const currentColumns: number[] = [];
    Array.from(row.cells).forEach((cell, index) => {
        if (selected.has(cell)) {
            currentColumns.push(index);
        }
    });
    if (currentColumns.length === 0) {
        return;
    }
    range.insertNode(document.createElement("wbr"));
    const html = nodeElement.outerHTML;
    for (let k = 0; k < tableElement.rows.length; k++) {
        currentColumns.forEach(item => {
            tableElement.rows[k].cells[item]?.setAttribute("align", type);
        });
    }
    updateTransaction(protyle, nodeElement, html);
    focusByWbr(tableElement, range);
};

export const insertRow = (protyle: IProtyle, range: Range, cellElement: HTMLElement, nodeElement: Element, count = 1) => {
    const wbrElement = document.createElement("wbr");
    range.insertNode(wbrElement);
    const html = nodeElement.outerHTML;
    wbrElement.remove();

    let rowHTML = "";
    for (let m = 0; m < cellElement.parentElement.childElementCount; m++) {
        rowHTML += `<td align="${cellElement.parentElement.children[m].getAttribute("align") || ""}"></td>`;
    }
    let newRowElement: HTMLTableRowElement;
    if (cellElement.tagName === "TH") {
        const tbodyElement = nodeElement.querySelector("tbody");
        if (tbodyElement) {
            tbodyElement.insertAdjacentHTML("afterbegin", `<tr>${rowHTML}</tr>`.repeat(count));
            newRowElement = tbodyElement.firstElementChild as HTMLTableRowElement;
        } else {
            cellElement.parentElement.parentElement.insertAdjacentHTML("afterend", `<tbody>${`<tr>${rowHTML}</tr>`.repeat(count)}</tbody>`);
            newRowElement = cellElement.parentElement.parentElement.nextElementSibling.firstElementChild as HTMLTableRowElement;
        }
    } else {
        cellElement.parentElement.insertAdjacentHTML("afterend", `<tr>${rowHTML}</tr>`.repeat(count));
        newRowElement = cellElement.parentElement.nextElementSibling as HTMLTableRowElement;
    }
    range.selectNodeContents(newRowElement.cells[getColIndex(cellElement)]);
    range.collapse(true);
    focusByRange(range);
    updateTransaction(protyle, nodeElement, html);
    scrollToView(nodeElement, newRowElement, protyle);
};

export const insertRowAbove = (protyle: IProtyle, range: Range, cellElement: HTMLElement, nodeElement: Element, count = 1) => {
    const wbrElement = document.createElement("wbr");
    range.insertNode(wbrElement);
    const html = nodeElement.outerHTML;
    wbrElement.remove();
    let rowHTML = "";
    let hasNone = false;

    for (let m = 0; m < cellElement.parentElement.childElementCount; m++) {
        const currentCellElement = cellElement.parentElement.children[m] as HTMLTableCellElement;
        const className = currentCellElement.className;
        if (className === "fn__none") {
            hasNone = true;
        }
        const classAttr = className ? ` class="${className}"` : "";
        const tag = cellElement.tagName === "TH" ? "th" : "td";
        rowHTML += `<${tag}${classAttr} colspan="${currentCellElement.colSpan}" align="${currentCellElement.getAttribute("align") || ""}"></${tag}>`;
    }

    if (hasNone) {
        let previousTrElement = cellElement.parentElement.previousElementSibling;
        let rowCount = 1;
        while (previousTrElement) {
            rowCount++;
            Array.from(previousTrElement.children).forEach((cell: HTMLTableCellElement) => {
                if (cell.rowSpan >= rowCount && cell.rowSpan > 1) {
                    cell.rowSpan = cell.rowSpan + 1;
                }
            });
            previousTrElement = previousTrElement.previousElementSibling;
        }
    }
    let newRowElement: HTMLTableRowElement;
    if (cellElement.parentElement.parentElement.tagName === "THEAD" && !cellElement.parentElement.previousElementSibling) {
        cellElement.parentElement.parentElement.insertAdjacentHTML("beforebegin", `<thead><tr>${rowHTML}</tr></thead>`);
        newRowElement = nodeElement.querySelector("thead tr");
        cellElement.parentElement.parentElement.nextElementSibling.insertAdjacentHTML("afterbegin", cellElement.parentElement.parentElement.innerHTML.replace(/<th/g, "<td").replace(/<\/th>/g, "</td>"));
        if (count > 1) {
            cellElement.parentElement.parentElement.nextElementSibling.insertAdjacentHTML("afterbegin", `<tr>${rowHTML.replace(/<th/g, "<td").replace(/<\/th>/g, "</td>")}</tr>`.repeat(count - 1));
        }
        cellElement.parentElement.parentElement.remove();
    } else {
        cellElement.parentElement.insertAdjacentHTML("beforebegin", `<tr>${rowHTML}</tr>`.repeat(count));
        newRowElement = cellElement.parentElement.previousElementSibling as HTMLTableRowElement;
    }
    range.selectNodeContents(newRowElement.cells[getColIndex(cellElement)]);
    range.collapse(true);
    focusByRange(range);
    updateTransaction(protyle, nodeElement, html);
    scrollToView(nodeElement, newRowElement, protyle);
};

export const insertColumn = (protyle: IProtyle, nodeElement: Element, cellElement: HTMLElement, type: InsertPosition, range: Range, count = 1) => {
    const wbrElement = document.createElement("wbr");
    range.insertNode(wbrElement);
    const html = nodeElement.outerHTML;
    wbrElement.remove();
    const index = getColIndex(cellElement);
    const tableElement = nodeElement.querySelector("table");
    for (let i = 0; i < tableElement.rows.length; i++) {
        const colCellElement = tableElement.rows[i].cells[index];
        const tag = colCellElement.tagName.toLowerCase();
        let html = "";
        if (colCellElement === cellElement) {
            html = `<${tag}><wbr></${tag}>` + `<${tag}></${tag}>`.repeat(count - 1);
        } else {
            html = `<${tag}></${tag}>`.repeat(count);
        }
        colCellElement.insertAdjacentHTML(type, html);
    }
    if (type === "afterend" && cellElement.offsetLeft + cellElement.clientWidth + 60 >
        nodeElement.firstElementChild.scrollLeft + nodeElement.firstElementChild.clientWidth) {
        nodeElement.firstElementChild.scrollLeft = cellElement.offsetLeft + cellElement.clientWidth + 60 - nodeElement.firstElementChild.clientWidth;
    } else if (type === "beforebegin" && cellElement.offsetLeft - 60 * count < nodeElement.firstElementChild.scrollLeft) {
        nodeElement.firstElementChild.scrollLeft = cellElement.offsetLeft - 60 * count;
    }
    tableElement.querySelectorAll("col")[index].insertAdjacentHTML(type, "<col style='min-width: 60px;'>".repeat(count));
    focusByWbr(nodeElement, range);
    updateTransaction(protyle, nodeElement, html);
};

export const deleteRow = (protyle: IProtyle, range: Range, cellElement: HTMLElement, nodeElement: Element) => {
    if (cellElement.parentElement.parentElement.tagName !== "THEAD") {
        const wbrElement = document.createElement("wbr");
        range.insertNode(wbrElement);
        const html = nodeElement.outerHTML;
        wbrElement.remove();
        const index = getColIndex(cellElement);
        const tbodyElement = cellElement.parentElement.parentElement;
        let previousTrElement = tbodyElement.previousElementSibling.lastElementChild as HTMLTableRowElement;
        if (cellElement.parentElement.previousElementSibling) {
            previousTrElement = cellElement.parentElement.previousElementSibling as HTMLTableRowElement;
        }

        if (tbodyElement.childElementCount === 1) {
            tbodyElement.remove();
        } else {
            cellElement.parentElement.remove();
        }
        range.selectNodeContents(previousTrElement.cells[index]);
        range.collapse(true);
        focusByRange(range);
        scrollToView(nodeElement, previousTrElement, protyle);
        updateTransaction(protyle, nodeElement, html);
    }
};

export const deleteColumn = (protyle: IProtyle, range: Range, nodeElement: Element, cellElement: HTMLElement) => {
    const wbrElement = document.createElement("wbr");
    range.insertNode(wbrElement);
    const html = nodeElement.outerHTML;
    wbrElement.remove();
    const index = getColIndex(cellElement);
    const sideCellElement = (cellElement.previousElementSibling || cellElement.nextElementSibling) as HTMLElement;
    if (sideCellElement) {
        range.selectNodeContents(sideCellElement);
        range.collapse(true);
        if (sideCellElement.offsetLeft + sideCellElement.clientWidth > nodeElement.firstElementChild.scrollLeft + nodeElement.firstElementChild.clientWidth) {
            nodeElement.firstElementChild.scrollLeft = sideCellElement.offsetLeft + sideCellElement.clientWidth - nodeElement.firstElementChild.clientWidth;
        }
    } else {
        nodeElement.classList.add("protyle-wysiwyg--select");
        removeBlock(protyle, nodeElement, range, "remove");
        return;
    }
    const tableElement = nodeElement.querySelector("table");
    for (let i = 0; i < tableElement.rows.length; i++) {
        const cells = tableElement.rows[i].cells;
        if (cells.length === 1) {
            tableElement.remove();
            break;
        }
        cells[index].remove();
    }
    nodeElement.querySelectorAll("col")[index]?.remove();
    updateTransaction(protyle, nodeElement, html);
    focusByRange(range);
};

export const moveRowToUp = (protyle: IProtyle, range: Range, cellElement: HTMLElement, nodeElement: Element) => {
    const rowElement = cellElement.parentElement;
    if (rowElement.parentElement.tagName === "THEAD") {
        return;
    }
    range.insertNode(document.createElement("wbr"));
    const html = nodeElement.outerHTML;
    if (rowElement.previousElementSibling) {
        rowElement.after(rowElement.previousElementSibling);
    } else {
        const headElement = rowElement.parentElement.previousElementSibling.firstElementChild;
        headElement.querySelectorAll("th").forEach(item => {
            const tdElement = document.createElement("td");
            tdElement.innerHTML = item.innerHTML;
            item.parentNode.replaceChild(tdElement, item);
        });
        rowElement.querySelectorAll("td").forEach(item => {
            const thElement = document.createElement("th");
            thElement.innerHTML = item.innerHTML;
            item.parentNode.replaceChild(thElement, item);
        });
        rowElement.after(headElement);
        rowElement.parentElement.previousElementSibling.append(rowElement);
    }
    updateTransaction(protyle, nodeElement, html);
    focusByWbr(nodeElement, range);
    scrollCenter(protyle, rowElement);
};

export const moveRowToDown = (protyle: IProtyle, range: Range, cellElement: HTMLElement, nodeElement: Element) => {
    const rowElement = cellElement.parentElement;
    if ((rowElement.parentElement.tagName === "TBODY" && !rowElement.nextElementSibling) ||
        (rowElement.parentElement.tagName === "THEAD" && !rowElement.parentElement.nextElementSibling)) {
        return;
    }
    range.insertNode(document.createElement("wbr"));
    const html = nodeElement.outerHTML;
    if (rowElement.nextElementSibling) {
        rowElement.before(rowElement.nextElementSibling);
    } else {
        const firstRowElement = rowElement.parentElement.nextElementSibling.firstElementChild;
        firstRowElement.querySelectorAll("td").forEach(item => {
            const thElement = document.createElement("th");
            thElement.innerHTML = item.innerHTML;
            item.parentNode.replaceChild(thElement, item);
        });
        rowElement.querySelectorAll("th").forEach(item => {
            const tdElement = document.createElement("td");
            tdElement.innerHTML = item.innerHTML;
            item.parentNode.replaceChild(tdElement, item);
        });
        rowElement.after(firstRowElement);
        rowElement.parentElement.nextElementSibling.insertAdjacentElement("afterbegin", rowElement);
    }
    updateTransaction(protyle, nodeElement, html);
    focusByWbr(nodeElement, range);
    scrollCenter(protyle, rowElement);
};

export const moveColumnToLeft = (protyle: IProtyle, range: Range, cellElement: HTMLElement, nodeElement: Element) => {
    if (!cellElement.previousElementSibling) {
        return;
    }
    range.insertNode(document.createElement("wbr"));
    const html = nodeElement.outerHTML;
    let cellIndex = 0;
    Array.from(cellElement.parentElement.children).find((item, index) => {
        if (cellElement === item) {
            cellIndex = index;
            return true;
        }
    });

    nodeElement.querySelectorAll("tr").forEach((trElement) => {
        trElement.cells[cellIndex].after(trElement.cells[cellIndex - 1]);
    });
    if (cellElement.offsetLeft < nodeElement.firstElementChild.scrollLeft) {
        nodeElement.firstElementChild.scrollLeft = cellElement.offsetLeft;
    }
    const colElements = nodeElement.querySelectorAll("col");
    colElements[cellIndex].after(colElements[cellIndex - 1]);
    updateTransaction(protyle, nodeElement, html);
    focusByWbr(nodeElement, range);
};

export const moveColumnToRight = (protyle: IProtyle, range: Range, cellElement: HTMLElement, nodeElement: Element) => {
    if (!cellElement.nextElementSibling) {
        return;
    }
    range.insertNode(document.createElement("wbr"));
    const html = nodeElement.outerHTML;
    let cellIndex = 0;
    Array.from(cellElement.parentElement.children).find((item, index) => {
        if (cellElement === item) {
            cellIndex = index;
            return true;
        }
    });
    nodeElement.querySelectorAll("tr").forEach((trElement) => {
        trElement.cells[cellIndex].before(trElement.cells[cellIndex + 1]);
    });
    if (cellElement.offsetLeft + cellElement.clientWidth > nodeElement.firstElementChild.scrollLeft + nodeElement.firstElementChild.clientWidth) {
        nodeElement.firstElementChild.scrollLeft = cellElement.offsetLeft + cellElement.clientWidth - nodeElement.firstElementChild.clientWidth;
    }
    const colElements = nodeElement.querySelectorAll("col");
    colElements[cellIndex].before(colElements[cellIndex + 1]);
    updateTransaction(protyle, nodeElement, html);
    focusByWbr(nodeElement, range);
};

export const fixTable = (protyle: IProtyle, event: KeyboardEvent, range: Range) => {
    const cellElement = (hasClosestByTag(range.startContainer, "TD") || hasClosestByTag(range.startContainer, "TH")) as HTMLTableCellElement;
    const nodeElement = hasClosestBlock(range.startContainer) as HTMLTableElement;
    if (!cellElement || !nodeElement) {
        return false;
    }
    const selectedElement = protyle.wysiwyg.element.querySelector(".protyle-wysiwyg--select");
    if (selectedElement && !selectedElement.contains(cellElement)) {
        return false;
    }
    if (event.key === "Backspace" && range.toString() === "") {
        const previousElement = hasPreviousSibling(range.startContainer) as Element;
        if (range.startOffset === 1 && previousElement.nodeType === 1 && previousElement.tagName === "BR" &&
            range.startContainer.textContent.length === 1 && !hasNextSibling(range.startContainer)) {
            previousElement.insertAdjacentHTML("beforebegin", "<br>");
            return false;
        }
    }

    if (event.key === "Enter" && event.shiftKey && isNotCtrl(event) && !event.altKey) {
        const wbrElement = document.createElement("wbr");
        range.insertNode(wbrElement);
        const oldHTML = nodeElement.outerHTML;
        wbrElement.remove();
        if (cellElement && !cellElement.innerHTML.endsWith("<br>")) {
            cellElement.insertAdjacentHTML("beforeend", "<br>");
        }
        range.extractContents();
        const types = protyle.toolbar.getCurrentType(range);
        if (types.includes("code") && range.startContainer.nodeType !== 3) {
            // 
            const brElement = document.createElement("br");
            (range.startContainer as HTMLElement).after(brElement);
            range.setStartAfter(brElement);
        } else {
            range.insertNode(document.createElement("br"));
        }
        range.collapse(false);
        scrollCenter(protyle);
        updateTransaction(protyle, nodeElement, oldHTML);
        event.preventDefault();
        return true;
    }

    if (!nodeElement.classList.contains("protyle-wysiwyg--select") && !hasClosestByClassName(nodeElement, "protyle-wysiwyg--select")) {
        if (isNotCtrl(event) && !event.shiftKey && !event.altKey && event.key === "Enter") {
            event.preventDefault();
            const trElement = cellElement.parentElement as HTMLTableRowElement;
            if ((!trElement.nextElementSibling && trElement.parentElement.tagName === "TBODY") ||
                (trElement.parentElement.tagName === "THEAD" && !trElement.parentElement.nextElementSibling)) {
                insertEmptyBlock(protyle, "afterend", nodeElement.getAttribute("data-node-id"));
                return true;
            }
            let nextElement = trElement.nextElementSibling as HTMLTableRowElement;
            if (!nextElement) {
                nextElement = trElement.parentElement.nextElementSibling.firstChild as HTMLTableRowElement;
            }
            if (!nextElement) {
                return true;
            }
            range.selectNodeContents(nextElement.cells[getColIndex(cellElement)]);
            range.collapse(true);
            scrollCenter(protyle);
            return true;
        }
        if (event.key === "ArrowRight" && range.toString() === "" &&
            !nodeElement.nextElementSibling &&
            cellElement === nodeElement.querySelector("table").lastElementChild.lastElementChild.lastElementChild &&
            getSelectionOffset(cellElement, protyle.wysiwyg.element, range).start === cellElement.innerText.length) {
            event.preventDefault();
            insertEmptyBlock(protyle, "afterend", nodeElement.getAttribute("data-node-id"));
            return true;
        }
        if (event.key === "Tab" && isNotCtrl(event)) {
            if (event.shiftKey) {
                goPreviousCell(cellElement, range);
                event.preventDefault();
                return true;
            }

            let nextElement = cellElement.nextElementSibling;
            if (!nextElement) {
                if (cellElement.parentElement.nextElementSibling) {
                    nextElement = cellElement.parentElement.nextElementSibling.firstElementChild;
                } else if (cellElement.parentElement.parentElement.tagName === "THEAD" &&
                    cellElement.parentElement.parentElement.nextElementSibling) {
                    nextElement =
                        cellElement.parentElement.parentElement.nextElementSibling.firstElementChild.firstElementChild;
                } else {
                    nextElement = null;
                }
            }
            if (nextElement) {
                range.selectNodeContents(nextElement);
            } else {
                insertRow(protyle, range, cellElement.parentElement.firstElementChild as HTMLTableCellElement, nodeElement);
            }
            event.preventDefault();
            return true;
        }

        if (event.key === "ArrowUp" && isNotCtrl(event) && !event.shiftKey && !event.altKey) {
            if (cellElement.firstChild) {
                let firstChild = cellElement.firstChild;
                while (firstChild) {
                    if (firstChild.textContent === "" && firstChild.nodeType === 3) {
                        if (!firstChild.nextSibling) {
                            break;
                        }
                        firstChild = firstChild.nextSibling;
                    } else {
                        break;
                    }
                }
                const rangeTemp = document.createRange();
                rangeTemp.selectNodeContents(firstChild);
                rangeTemp.collapse(true);
                const rangeRects = range.getClientRects().length === 0 ? getSelectionPosition(cellElement, range) : range.getClientRects()[0];
                const rangeTempRects = rangeTemp.getClientRects().length === 0 ? getSelectionPosition(cellElement, rangeTemp) : rangeTemp.getClientRects()[0];
                if (rangeTempRects.top < rangeRects.top) {
                    return false;
                }
            }
            const trElement = cellElement.parentElement as HTMLTableRowElement;
            let previousElement = trElement.previousElementSibling as HTMLTableRowElement;
            if (!previousElement) {
                previousElement = trElement.parentElement.previousElementSibling.lastElementChild as HTMLTableRowElement;
            }
            if (!previousElement || previousElement?.tagName === "COL") {
                return false;
            }
            const currentColIndex = getColIndex(cellElement);
            let newCellElement = previousElement.cells[currentColIndex];
            while (previousElement) {
                let i = 0;
                while (newCellElement && newCellElement.classList.contains("fn__none")) {
                    i++;
                    newCellElement = newCellElement.previousElementSibling as HTMLTableCellElement;
                }
                if (newCellElement.colSpan < 2 && i !== 0) {
                    previousElement = previousElement.previousElementSibling as HTMLTableRowElement;
                    newCellElement = previousElement.cells[currentColIndex];
                } else if (newCellElement.colSpan > i) {
                    break;
                }
            }

            range.selectNodeContents(newCellElement);
            range.collapse(false);
            scrollCenter(protyle);
            event.preventDefault();
            return true;
        }

        if (event.key === "ArrowDown" && isNotCtrl(event) && !event.shiftKey && !event.altKey) {
            if (cellElement.lastChild) {
                let lastChild = cellElement.lastChild;
                while (lastChild) {
                    if (lastChild.textContent === "" && lastChild.nodeType === 3) {
                        if (!lastChild.previousSibling) {
                            break;
                        }
                        lastChild = lastChild.previousSibling;
                    } else {
                        break;
                    }
                }
                const rangeTemp = document.createRange();
                rangeTemp.selectNodeContents(lastChild);
                rangeTemp.collapse(false);
                if (getSelectionPosition(cellElement, rangeTemp).top > getSelectionPosition(cellElement, range).top) {
                    return false;
                }
            }
            const trElement = cellElement.parentElement as HTMLTableRowElement;
            if ((!trElement.nextElementSibling && trElement.parentElement.tagName === "TBODY") ||
                (trElement.parentElement.tagName === "THEAD" && !trElement.parentElement.nextElementSibling)) {
                return false;
            }
            let nextElement = trElement.nextElementSibling as HTMLTableRowElement;
            if (!nextElement) {
                nextElement = trElement.parentElement.nextElementSibling.firstChild as HTMLTableRowElement;
            }
            if (!nextElement) {
                return false;
            }
            let rowSpan = cellElement.rowSpan;
            while (rowSpan > 1) {
                rowSpan--;
                nextElement = nextElement.nextElementSibling as HTMLTableRowElement;
            }
            let nextCellElement = nextElement.cells[getColIndex(cellElement)];
            while (nextCellElement.classList.contains("fn__none") && nextCellElement.nextElementSibling) {
                nextCellElement = nextCellElement.previousElementSibling as HTMLTableCellElement;
            }
            range.selectNodeContents(nextCellElement);
            range.collapse(true);
            scrollCenter(protyle);
            event.preventDefault();
            return true;
        }

        if (isNotCtrl(event) && !event.shiftKey && !event.altKey && event.key === "Backspace"
            && getSelectionOffset(cellElement, protyle.wysiwyg.element, range).start === 0 && range.toString() === "" &&
            (range.startOffset === 0 || (range.startOffset === 1 && cellElement.querySelectorAll("br").length === 1))) {
            const previousCellElement = goPreviousCell(cellElement, range, false);
            if (!previousCellElement && nodeElement.previousElementSibling) {
                focusBlock(nodeElement.previousElementSibling, undefined, false);
            }
            scrollCenter(protyle);
            event.preventDefault();
            return true;
        }

        if (matchHotKey(window.scribli.config.keymap.editor.general.alignLeft.custom, event)) {
            setTableAlign(protyle, [cellElement], nodeElement, "left", range);
            event.preventDefault();
            return true;
        }
        if (matchHotKey(window.scribli.config.keymap.editor.general.alignCenter.custom, event)) {
            setTableAlign(protyle, [cellElement], nodeElement, "center", range);
            event.preventDefault();
            return true;
        }
        if (matchHotKey(window.scribli.config.keymap.editor.general.alignRight.custom, event)) {
            setTableAlign(protyle, [cellElement], nodeElement, "right", range);
            event.preventDefault();
            return true;
        }
    }

    const tableElement = nodeElement.querySelector("table");
    const hasNone = cellElement.parentElement.querySelector(".fn__none");
    let hasColSpan = false;
    let hasRowSpan = false;
    Array.from(cellElement.parentElement.children).forEach((item: HTMLTableCellElement) => {
        if (item.colSpan > 1) {
            hasColSpan = true;
        }
        if (item.rowSpan > 1) {
            hasRowSpan = true;
        }
    });
    let previousHasNone: false | Element = false;
    let previousHasColSpan = false;
    let previousHasRowSpan = false;
    let previousRowElement = cellElement.parentElement.previousElementSibling;
    if (!previousRowElement && cellElement.parentElement.parentElement.tagName === "TBODY") {
        previousRowElement = tableElement.querySelector("thead").lastElementChild;
    }
    if (previousRowElement) {
        previousHasNone = previousRowElement.querySelector(".fn__none");
        Array.from(previousRowElement.children).forEach((item: HTMLTableCellElement) => {
            if (item.colSpan > 1) {
                previousHasColSpan = true;
            }
            if (item.rowSpan > 1) {
                previousHasRowSpan = true;
            }
        });
    }
    let nextHasNone: false | Element = false;
    let nextHasColSpan = false;
    let nextHasRowSpan = false;
    let nextRowElement = cellElement.parentElement.nextElementSibling;
    if (!nextRowElement && cellElement.parentElement.parentElement.tagName === "THEAD") {
        nextRowElement = tableElement.querySelector("tbody")?.firstElementChild;
    }
    if (nextRowElement) {
        nextHasNone = nextRowElement.querySelector(".fn__none");
        Array.from(nextRowElement.children).forEach((item: HTMLTableCellElement) => {
            if (item.colSpan > 1) {
                nextHasColSpan = true;
            }
            if (item.rowSpan > 1) {
                nextHasRowSpan = true;
            }
        });
    }
    const colIndex = getColIndex(cellElement);
    let colIsPure = true;
    Array.from(tableElement.rows).find(item => {
        const cellElement = item.cells[colIndex];
        if (cellElement.classList.contains("fn__none") || cellElement.colSpan > 1 || cellElement.rowSpan > 1) {
            colIsPure = false;
            return true;
        }
    });
    let nextColIsPure = true;
    Array.from(tableElement.rows).find(item => {
        const cellElement = item.cells[colIndex + 1];
        if (cellElement && (cellElement.classList.contains("fn__none") || cellElement.colSpan > 1 || cellElement.rowSpan > 1)) {
            nextColIsPure = false;
            return true;
        }
    });
    let previousColIsPure = true;
    Array.from(tableElement.rows).find(item => {
        const cellElement = item.cells[colIndex - 1];
        if (cellElement && (cellElement.classList.contains("fn__none") || cellElement.colSpan > 1 || cellElement.rowSpan > 1)) {
            previousColIsPure = false;
            return true;
        }
    });
    if (matchHotKey(window.scribli.config.keymap.editor.table.moveToUp.custom, event)) {
        if ((!hasNone || (hasNone && !hasRowSpan && hasColSpan)) &&
            (!previousHasNone || (previousHasNone && !previousHasRowSpan && previousHasColSpan))) {
            moveRowToUp(protyle, range, cellElement, nodeElement);
        }
        event.preventDefault();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table.moveToDown.custom, event)) {
        if ((!hasNone || (hasNone && !hasRowSpan && hasColSpan)) &&
            (!nextHasNone || (nextHasNone && !nextHasRowSpan && nextHasColSpan))) {
            moveRowToDown(protyle, range, cellElement, nodeElement);
        }
        event.preventDefault();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table.moveToLeft.custom, event)) {
        if (colIsPure && previousColIsPure) {
            moveColumnToLeft(protyle, range, cellElement, nodeElement);
        }
        event.preventDefault();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table.moveToRight.custom, event)) {
        if (colIsPure && nextColIsPure) {
            moveColumnToRight(protyle, range, cellElement, nodeElement);
        }
        event.preventDefault();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table.insertRowAbove.custom, event)) {
        insertRowAbove(protyle, range, cellElement, nodeElement);
        event.preventDefault();
        event.stopPropagation();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table.insertRowBelow.custom, event)) {
        if (!nextHasNone || (nextHasNone && !nextHasRowSpan && nextHasColSpan)) {
            insertRow(protyle, range, cellElement, nodeElement);
        }
        event.preventDefault();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table.insertColumnLeft.custom, event)) {
        if (colIsPure || previousColIsPure) {
            insertColumn(protyle, nodeElement, cellElement, "beforebegin", range);
        }
        event.preventDefault();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table.insertColumnRight.custom, event)) {
        if (colIsPure || nextColIsPure) {
            insertColumn(protyle, nodeElement, cellElement, "afterend", range);
        }
        event.preventDefault();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table["delete-row"].custom, event)) {
        if ((!hasNone && !hasRowSpan) || //
            (hasNone && !hasRowSpan && hasColSpan)) {
            deleteRow(protyle, range, cellElement, nodeElement);
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
    }

    if (matchHotKey(window.scribli.config.keymap.editor.table["delete-column"].custom, event)) {
        if (colIsPure) {
            deleteColumn(protyle, range, nodeElement, cellElement);
        }
        event.preventDefault();
        return true;
    }
};

export const isIncludeCell = (options: {
    tableSelectElement: HTMLElement,
    scrollLeft: number,
    scrollTop: number,
    item: HTMLTableCellElement,
}) => {
    if (options.item.offsetLeft + 6 > options.tableSelectElement.offsetLeft + options.scrollLeft &&
        options.item.offsetLeft + options.item.clientWidth - 6 < options.tableSelectElement.offsetLeft + options.scrollLeft + options.tableSelectElement.clientWidth &&
        options.item.offsetTop + 6 > options.tableSelectElement.offsetTop + options.scrollTop &&
        options.item.offsetTop + options.item.clientHeight - 6 < options.tableSelectElement.offsetTop + options.scrollTop + options.tableSelectElement.clientHeight) {
        return true;
    }
    return false;
};

export const clearTableCell = (protyle: IProtyle, tableBlockElement: HTMLElement) => {
    if (!tableBlockElement) {
        return;
    }
    const tableSelectElement = tableBlockElement.querySelector(".table__select") as HTMLElement;
    const selectCellElements: HTMLTableCellElement[] = [];
    const scrollLeft = tableBlockElement.firstElementChild.scrollLeft;
    const scrollTop = tableBlockElement.querySelector("table").scrollTop;
    tableBlockElement.querySelectorAll("th, td").forEach((item: HTMLTableCellElement) => {
        if (!item.classList.contains("fn__none") && isIncludeCell({
            tableSelectElement,
            scrollLeft,
            scrollTop,
            item,
        })) {
            selectCellElements.push(item);
        }
    });
    tableSelectElement.removeAttribute("style");
    if (getSelection().rangeCount > 0) {
        const range = getSelection().getRangeAt(0);
        if (tableBlockElement.contains(range.startContainer)) {
            range.insertNode(document.createElement("wbr"));
        }
    }
    const oldHTML = tableBlockElement.outerHTML;
    tableBlockElement.querySelector("wbr")?.remove();
    tableBlockElement.setAttribute("updated", dayjs().format("YYYYMMDDHHmmss"));
    selectCellElements.forEach(item => {
        item.innerHTML = "";
    });
    updateTransaction(protyle, tableBlockElement, oldHTML);
};

export const updateTableTitle = (protyle: IProtyle, nodeElement: Element) => {
    const captionElement = nodeElement.querySelector("caption");
    window.scribli.menus.menu.remove();
    const dialog = new Dialog({
        title: window.scribli.languages.table,
        width: isMobile() ? "92vw" : "520px",
        content: `<div class="b3-dialog__content">
    <label>
        <div>${window.scribli.languages.title}</div>
        <div class="fn__hr"></div>
        <input class="b3-text-field fn__block">
    </label>
    <div class="fn__hr--b"></div>
    <label>
        <div>${window.scribli.languages.position}</div>
        <div class="fn__hr"></div>
        <select class="b3-select fn__block">
            <option value="top">${window.scribli.languages.up}</option>
            <option value="bottom" ${captionElement?.style.captionSide === "bottom" ? "selected" : ""}>${window.scribli.languages.down}</option>
        </select>
    </label>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel">${window.scribli.languages.cancel}</button><div class="fn__space"></div>
    <button class="b3-button b3-button--text">${window.scribli.languages.confirm}</button>
</div>
<div>`,
    });
    const html = nodeElement.outerHTML;
    const inputElement = dialog.element.querySelector(".b3-text-field") as HTMLInputElement;
    const btnsElement = dialog.element.querySelectorAll(".b3-button");
    dialog.bindInput(inputElement, () => {
        (btnsElement[1] as HTMLButtonElement).click();
    });
    btnsElement[0].addEventListener("click", () => {
        dialog.destroy();
    });
    btnsElement[1].addEventListener("click", () => {
        const title = inputElement.value.trim();
        const location = (dialog.element.querySelector("select") as HTMLSelectElement).value;
        if (title) {
            const html = `<caption contenteditable="false" ${location === "bottom" ? 'style="caption-side: bottom;"' : ""}>${Lute.EscapeHTMLStr(title)}</caption>`;
            if (captionElement) {
                captionElement.outerHTML = html;
            } else {
                nodeElement.querySelector("table").insertAdjacentHTML("afterbegin", html);
            }
            nodeElement.setAttribute("caption", Lute.EscapeHTMLStr(html));
        } else {
            if (captionElement) {
                captionElement.remove();
            }
            nodeElement.removeAttribute("caption");
        }
        updateTransaction(protyle, nodeElement, html);
        dialog.destroy();
    });
    inputElement.value = captionElement?.textContent || "";
    inputElement.focus();
    inputElement.select();
};

interface ITableCellInfo {
    cell: HTMLTableCellElement;
    row: number;
    col: number;
    rowspan: number;
    colspan: number;
}

interface ITableGrid {
    cellInfos: ITableCellInfo[];
    sectionOfRow: string[];
    rowCount: number;
}

export interface ITableRangeCell {
    cell: HTMLTableCellElement;
    row: number;
    col: number;
}

const buildTableGrid = (tableElement: HTMLElement): ITableGrid => {
    const cellInfos: ITableCellInfo[] = [];
    const sectionOfRow: string[] = [];
    const occupiedUntil: number[] = [];
    const trElements = Array.from(tableElement.querySelectorAll("tr"))
        .filter(tr => tr.closest("table") === tableElement) as HTMLTableRowElement[];
    let groupEnd = 0;
    trElements.forEach((tr, rowIdx) => {
        if (rowIdx >= groupEnd) {
            groupEnd = rowIdx + 1;
            while (groupEnd < trElements.length && trElements[groupEnd].parentElement === tr.parentElement) {
                groupEnd++;
            }
            occupiedUntil.length = 0;
        }
        const section = (tr.parentElement && (tr.parentElement.tagName === "THEAD")) ? "thead" : "tbody";
        sectionOfRow[rowIdx] = section;
        let colIdx = 0;
        Array.from(tr.cells).forEach(cell => {
            if (cell.classList.contains("fn__none")) {
                return;
            }
            const remaining = groupEnd - rowIdx;
            const rowspan = cell.rowSpan === 0 ? remaining : Math.min(cell.rowSpan, remaining);
            const colspan = cell.colSpan;
            while (occupiedUntil[colIdx] > rowIdx) {
                colIdx++;
            }
            cellInfos.push({cell, row: rowIdx, col: colIdx, rowspan, colspan});
            for (let dc = 0; dc < colspan; dc++) {
                occupiedUntil[colIdx + dc] = Math.max(occupiedUntil[colIdx + dc] || 0, rowIdx + rowspan);
            }
            colIdx += colspan;
        });
    });

    return {cellInfos, sectionOfRow, rowCount: trElements.length};
};

const getTableRangeBounds = (cellInfos: ITableCellInfo[], rowCount: number, startCell: HTMLElement, endCell: HTMLElement) => {
    const startInfo = cellInfos.find(info => info.cell === startCell);
    const endInfo = cellInfos.find(info => info.cell === endCell);
    if (!startInfo || !endInfo) {
        return undefined;
    }
    return {
        rowStart: Math.min(startInfo.row, endInfo.row),
        rowEnd: Math.min(rowCount - 1,
            Math.max(startInfo.row + startInfo.rowspan - 1, endInfo.row + endInfo.rowspan - 1)),
        colStart: Math.min(startInfo.col, endInfo.col),
        colEnd: Math.max(startInfo.col + startInfo.colspan - 1, endInfo.col + endInfo.colspan - 1),
    };
};

export const tablePasteTargets = (table: HTMLTableElement, start: HTMLTableCellElement, end: HTMLTableCellElement, height: number) => {
    const {cellInfos, rowCount} = buildTableGrid(table);
    const bounds = getTableRangeBounds(cellInfos, rowCount, start, end);
    if (!bounds) return [];
    const width = cellInfos.reduce((max, item) => Math.max(max, item.col + item.colspan), 0);
    const body = table.tBodies[table.tBodies.length - 1] || (bounds.rowStart + height > rowCount ? table.createTBody() : undefined);
    const last = cellInfos.filter(item => item.row + item.rowspan === rowCount);
    for (let row = rowCount; row < bounds.rowStart + height; row++) {
        const tr = body.insertRow();
        for (let col = 0; col < width; col++) {
            const cell = tr.insertCell();
            const above = last.find(item => item.col <= col && col < item.col + item.colspan);
            if (!above) continue;
            if (above.cell.parentElement.parentElement === body && (above.cell.rowSpan === 0 || above.row + above.cell.rowSpan > row)) {
                cell.classList.add("fn__none");
            } else {
                cell.style.textAlign = above.cell.style.textAlign || above.cell.getAttribute("align") || "";
            }
        }
    }
    return getTableRangeCells(table).filter(item => item.row >= bounds.rowStart && item.col >= bounds.colStart)
        .map(item => ({cell: item.cell, row: item.row - bounds.rowStart, col: item.col - bounds.colStart}));
};

export const getTableRangeCells = (tableElement: HTMLElement, startCell?: HTMLElement, endCell?: HTMLElement) => {
    const {cellInfos, rowCount} = buildTableGrid(tableElement);
    if (!startCell || !endCell) {
        return cellInfos.map(info => ({cell: info.cell, row: info.row, col: info.col}));
    }
    const bounds = getTableRangeBounds(cellInfos, rowCount, startCell, endCell);
    if (!bounds) {
        return [];
    }
    const ret: ITableRangeCell[] = [];
    cellInfos.forEach(info => {
        const row = Math.max(info.row, bounds.rowStart);
        const rowEnd = Math.min(info.row + info.rowspan - 1, bounds.rowEnd);
        const col = Math.max(info.col, bounds.colStart);
        const colEnd = Math.min(info.col + info.colspan - 1, bounds.colEnd);
        if (row <= rowEnd && col <= colEnd) {
            ret.push({cell: info.cell, row: row - bounds.rowStart, col: col - bounds.colStart});
        }
    });
    return ret;
};

export const getTableRangeHTML = (tableElement: HTMLElement, startCell: HTMLElement, endCell: HTMLElement) => {
    const {cellInfos, sectionOfRow, rowCount} = buildTableGrid(tableElement);

    const bounds = getTableRangeBounds(cellInfos, rowCount, startCell, endCell);
    if (!bounds) {
        return "";
    }

    const selRowStart = bounds.rowStart;
    const selRowEnd = bounds.rowEnd;
    const selColStart = bounds.colStart;
    const selColEnd = bounds.colEnd;

    type OutCell = {
        newCell: HTMLTableCellElement;
        newRow: number;
        newCol: number;
        newRowspan: number;
        newColspan: number
    };
    const outCells: OutCell[] = [];
    cellInfos.forEach(info => {
        const interRowStart = Math.max(info.row, selRowStart);
        const interRowEnd = Math.min(info.row + info.rowspan - 1, selRowEnd);
        const interColStart = Math.max(info.col, selColStart);
        const interColEnd = Math.min(info.col + info.colspan - 1, selColEnd);
        if (interRowStart > interRowEnd || interColStart > interColEnd) {
            return;
        }
        const newRow = interRowStart - selRowStart;
        const newCol = interColStart - selColStart;
        const newRowspan = interRowEnd - interRowStart + 1;
        const newColspan = interColEnd - interColStart + 1;
        const newCell = info.cell.cloneNode(true) as HTMLTableCellElement;
        newCell.classList.remove("fn__none");
        if (newRowspan > 1) {
            newCell.setAttribute("rowspan", String(newRowspan));
        } else {
            newCell.removeAttribute("rowspan");
        }
        if (newColspan > 1) {
            newCell.setAttribute("colspan", String(newColspan));
        } else {
            newCell.removeAttribute("colspan");
        }
        outCells.push({newCell, newRow, newCol, newRowspan, newColspan});
    });

    if (outCells.length === 0) {
        return "";
    }
    const maxOutRow = outCells.reduce((m, oc) => Math.max(m, oc.newRow + oc.newRowspan - 1), 0);
    const maxOutCol = outCells.reduce((m, oc) => Math.max(m, oc.newCol + oc.newColspan - 1), 0);
    const anchorsByRow = new Map<number, Map<number, OutCell>>();
    outCells.forEach(oc => {
        let anchors = anchorsByRow.get(oc.newRow);
        if (!anchors) {
            anchors = new Map<number, OutCell>();
            anchorsByRow.set(oc.newRow, anchors);
        }
        anchors.set(oc.newCol, oc);
    });
    const outSection = (outRow: number) => {
        const origRow = selRowStart + outRow;
        return (origRow < sectionOfRow.length && sectionOfRow[origRow]) ? sectionOfRow[origRow] : "tbody";
    };
    let originalHeadRows = 0;
    while (originalHeadRows <= maxOutRow && outSection(originalHeadRows) === "thead") {
        originalHeadRows++;
    }
    const mergedHeadRows = outCells.reduce((max, item) => {
        return item.newRow === 0 ? Math.max(max, item.newRowspan) : max;
    }, 1);
    const headRows = Math.min(maxOutRow + 1, Math.max(originalHeadRows, mergedHeadRows));
    const getOutputSection = (outRow: number) => {
        return outRow < headRows ? "thead" : "tbody";
    };
    const getCellHTML = (cell: HTMLTableCellElement, section: string) => {
        const tagName = section === "thead" ? "th" : "td";
        if (cell.tagName.toLowerCase() === tagName) {
            return cell.outerHTML;
        }
        const outputCell = document.createElement(tagName);
        Array.from(cell.attributes).forEach(attribute => {
            outputCell.setAttribute(attribute.name, attribute.value);
        });
        outputCell.innerHTML = cell.innerHTML;
        return outputCell.outerHTML;
    };
    let html = "<table>";
    let curSection = "";
    const coveredUntil: number[] = [];
    const sourceRows = Array.from(tableElement.querySelectorAll("tr"))
        .filter(tr => tr.closest("table") === tableElement);
    for (let r = 0; r <= maxOutRow; r++) {
        const section = getOutputSection(r);
        if (section !== curSection) {
            if (curSection) {
                html += `</${curSection}>`;
            }
            html += `<${section}>`;
            curSection = section;
        }
        const style = sourceRows[selRowStart + r]?.getAttribute("style");
        html += style ? `<tr style="${escapeAttr(escapeHtml(style))}">` : "<tr>";
        for (let c = 0; c <= maxOutCol; c++) {
            const slot = anchorsByRow.get(r)?.get(c);
            if (slot) {
                html += getCellHTML(slot.newCell, section);
                for (let dc = 0; dc < slot.newColspan; dc++) {
                    coveredUntil[c + dc] = Math.max(coveredUntil[c + dc] || 0, r + slot.newRowspan);
                }
            } else if (coveredUntil[c] > r) {
                const tagName = section === "thead" ? "th" : "td";
                html += `<${tagName} class="fn__none"></${tagName}>`;
            } else {
                html += section === "thead" ? "<th></th>" : "<td></td>";
            }
        }
        html += "</tr>";
    }
    if (curSection) {
        html += `</${curSection}>`;
    }
    html += "</table>";
    return html;
};
