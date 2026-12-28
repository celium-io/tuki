// Reveal each screenshot shortly before it scrolls into view, which starts its download.
const observer = new IntersectionObserver(
  (entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      target.classList.add("near");
      observer.unobserve(target);
    }
  },
  { rootMargin: "400px 0px" },
);
document.querySelectorAll(".shot").forEach((shot) => observer.observe(shot));
