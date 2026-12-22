const page = globalThis.document;
const select = page.querySelector("#site");
const sell = page.querySelector("#sell");
const buttons = [...page.querySelectorAll("[data-note]")];
const posted = new Set();
let sold = false;

function showDestination() {
  for (const panel of page.querySelectorAll("[data-site]")) {
    panel.hidden = panel.dataset.site !== select.value;
  }
}

function render() {
  page.querySelector("#state").textContent = sold ? "Sold" : "Draft";
  sell.disabled = sold;
  sell.textContent = sold ? "Sold locally" : "Mark sold locally";
  for (const button of buttons) {
    const name = button.dataset.note;
    const marked = posted.has(name);
    button.disabled = sold && !marked;
    button.textContent = marked ? "Clear note" : sold ? "No note" : "Mark as posted";
    button.setAttribute("aria-label", button.textContent + " · " + name);
  }

  const summary = page.querySelector("#summary");
  if (sold) {
    summary.textContent = posted.size
      ? "Sold locally. Check remaining ads on " + [...posted].join(", ") + " before clearing each note."
      : "Sold locally. No posting notes remain.";
  } else {
    summary.textContent = posted.size ? "Marked posted on " + [...posted].join(", ") + "." : "No posting notes yet.";
  }
  if (sold) (buttons.find(button => !button.disabled) ?? page.querySelector("#reset")).focus();
}

for (const button of buttons) {
  button.addEventListener("click", () => {
    const name = button.dataset.note;
    if (posted.has(name)) posted.delete(name);
    else if (!sold) posted.add(name);
    render();
  });
}
sell.addEventListener("click", () => {
  sold = true;
  render();
});
select.addEventListener("change", showDestination);
function resetDemo() {
  posted.clear();
  sold = false;
  select.selectedIndex = 0;
  showDestination();
  render();
}
page.querySelector("#reset").addEventListener("click", resetDemo);
resetDemo();
