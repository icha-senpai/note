import {addClearButton} from "../../../util/addClearButton";
import {electronUndo} from "../../undo";

const collapseAvSearch = (searchInputElement: HTMLElement, viewsElement: HTMLElement) => {
    searchInputElement.tabIndex = -1;
    viewsElement.classList.remove("av__views--show");
    searchInputElement.style.width = "0";
    searchInputElement.style.paddingLeft = "0";
    searchInputElement.style.marginRight = "0";
};

export const showAVSearchError = (block: HTMLElement, message: string) => {
    const paging = block.querySelector<HTMLElement>('[data-type="av-load-more"][aria-busy="true"]');
    if (paging) {
        const status = document.createElement("span");
        status.className = "ft__error";
        status.setAttribute("role", "alert");
        status.textContent = message || window.scribli.languages.branchUnavailable;
        paging.parentElement.querySelector("[role=alert]")?.remove();
        paging.after(status);
        return true;
    }
    const header = block.querySelector(".av__header");
    const search = header?.querySelector<HTMLElement>('[data-type="av-search"]');
    if (!search) return false;
    header.querySelector("[data-search-error]")?.remove();
    const error = document.createElement("div");
    error.dataset.searchError = "";
    error.className = "ft__error";
    error.setAttribute("role", "alert");
    const retry = document.createElement("button");
    retry.className = "b3-button b3-button--text";
    retry.textContent = window.scribli.languages.retry;
    retry.onclick = event => {
        event.stopPropagation();
        search.dispatchEvent(new Event("input"));
    };
    error.append(message || window.scribli.languages.branchUnavailable, retry);
    header.append(error);
    return true;
};

export const bindAvSearch = (options: {
    blockElement: HTMLElement,
    query?: string,
    isSearching?: boolean,
    onChange: () => void,
}) => {
    const viewsElement = options.blockElement.querySelector(".av__views") as HTMLElement;
    const searchInputElement = options.blockElement.querySelector('[data-type="av-search"]') as HTMLElement;
    const trigger = viewsElement.querySelector<HTMLElement>('[data-type="av-search-icon"]');
    const container = viewsElement.closest(".av__container");
    const handleBodyKey = (event: KeyboardEvent) => {
        if (["av-load-more", "av-group-fold"].includes((event.target as HTMLElement).dataset.type) && ["Tab", "Enter", " "].includes(event.key)) {
            event.stopPropagation();
            if (event.repeat && event.key !== "Tab") event.preventDefault();
        }
    };
    container?.addEventListener("keydown", handleBodyKey);
    container?.addEventListener("keyup", handleBodyKey);
    // The surrounding editor treats Tab as indentation, even in the database title.
    options.blockElement.querySelector(".av__title")?.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Tab") event.stopPropagation();
    });
    viewsElement.querySelectorAll<HTMLElement>(".layout-tab-bar .item, span.block__icon[data-type]").forEach(control => {
        control.setAttribute("role", "button");
        control.tabIndex = 0;
        if (control.classList.contains("item")) {
            control.setAttribute("aria-pressed", String(control.classList.contains("item--focus")));
        }
    });
    viewsElement.addEventListener("keydown", event => {
        const control = (event.target as HTMLElement).closest<HTMLElement>("button, [role=button]");
        if (!control || event.isComposing || !["Enter", " ", "Tab"].includes(event.key)) return;
        event.stopPropagation();
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!event.repeat) control.click();
        }
    });
    viewsElement.addEventListener("keyup", event => event.stopPropagation());
    searchInputElement.textContent = options.query || "";
    if (options.isSearching) {
        searchInputElement.focus();
    }
    searchInputElement.addEventListener("compositionstart", (event: KeyboardEvent) => {
        event.stopPropagation();
    });
    searchInputElement.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.isComposing) {
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            const hadQuery = !!searchInputElement.textContent;
            searchInputElement.textContent = "";
            trigger.focus();
            if (hadQuery) searchInputElement.dispatchEvent(new Event("input"));
        } else if (event.key === "Enter") {
            event.preventDefault();
        } else {
            electronUndo(event);
        }
    });
    const searchInputChange = (event: Event) => {
        event.stopPropagation();
        if ((event as KeyboardEvent).isComposing) {
            return;
        }
        if (searchInputElement.textContent || document.activeElement === searchInputElement) {
            viewsElement.classList.add("av__views--show");
        } else {
            viewsElement.classList.remove("av__views--show");
        }
        options.onChange();
    };
    searchInputElement.addEventListener("input", searchInputChange);
    searchInputElement.addEventListener("cut", (event) => {
        setTimeout(() => {
            searchInputChange(event);
        });
    });
    searchInputElement.addEventListener("compositionend", () => {
        options.onChange();
    });
    searchInputElement.addEventListener("blur", (event: KeyboardEvent) => {
        if (event.isComposing) {
            return;
        }
        if (!searchInputElement.textContent) {
            collapseAvSearch(searchInputElement, viewsElement);
        }
    });
    addClearButton({
        inputElement: searchInputElement,
        right: 0,
        width: "1em",
        height: searchInputElement.clientHeight,
        clearCB() {
            collapseAvSearch(searchInputElement, viewsElement);
            trigger.focus();
            options.onChange();
        }
    });
};
