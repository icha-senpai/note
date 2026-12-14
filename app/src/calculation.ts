export interface CalculationStep {
    field: string;
    name: string;
    formula?: string;
    inputs?: string[];
    state: {value: string | number | boolean | null; origin?: string; error?: string};
}

export const showCalculation = (output: HTMLElement, steps: CalculationStep[], revision: string) => {
    const lang = window.scribli.languages;
    const title = document.createElement("h4");
    title.tabIndex = -1;
    title.textContent = `${lang.knowledgeCalculation} / ${revision}`;
    output.replaceChildren(title);
    const names = new Map(steps.map(step => [step.field, step.name]));
    for (const step of steps) {
        const line = document.createElement("p");
        const {value, origin, error} = step.state;
        const text = error || (value === null ? lang.collectionMissing : JSON.stringify(value));
        line.textContent = `${step.name}: ${text}${origin ? ` (${origin})` : ""}`;
        if (step.formula) {
            const code = document.createElement("code");
            code.textContent = step.formula;
            line.append(document.createElement("br"), code);
        }
        if (step.inputs?.length) {
            line.append(document.createElement("br"), `${lang.knowledgeInputs}: ${step.inputs.map(id => names.get(id)).join(", ")}`);
        }
        output.append(line);
    }
    window.requestAnimationFrame(() => title.focus());
};
