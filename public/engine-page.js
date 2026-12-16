// One language at a time: the browser's (Spanish or English), or the one picked with the link.
const titles = { es: 'Motor de Room Scanner', en: 'Room Scanner engine' };
function show(lang) {
  for (const section of document.querySelectorAll('section')) section.hidden = section.lang !== lang;
  document.documentElement.lang = lang;
  document.title = titles[lang];
}
const picked = location.hash.slice(1);
show(picked in titles ? picked : navigator.language.toLowerCase().startsWith('es') ? 'es' : 'en');
for (const link of document.querySelectorAll('[data-lang]')) {
  link.addEventListener('click', () => show(link.dataset.lang));
}
