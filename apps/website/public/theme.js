// Apply the saved choice before paint, including when browser storage is blocked.
const systemDark = matchMedia("(prefers-color-scheme: dark)");
function applyTheme(choice) {
  document.documentElement.dataset.theme = choice;
  const dark = choice === "dark" || (choice === "system" && systemDark.matches);
  document.querySelector('meta[name="theme-color"]').content = dark ? "#080b16" : "#fff8ec";
}
let preference;
try {
  preference = localStorage.getItem("tuki-theme");
} catch {}
applyTheme(["light", "dark"].includes(preference) ? preference : "system");
systemDark.onchange = () => applyTheme(document.documentElement.dataset.theme);
document.addEventListener("DOMContentLoaded", () => {
  const picker = document.querySelector("#theme");
  picker.value = document.documentElement.dataset.theme;
  picker.onchange = () => {
    applyTheme(picker.value);
    try {
      localStorage.setItem("tuki-theme", picker.value);
    } catch {}
  };
});
