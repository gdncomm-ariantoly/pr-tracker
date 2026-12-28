// Runs before the first paint: the static page is the PR view, so hide it when a menu link asked for another.
if (location.hash === '#orgsignals' || location.hash === '#settings') document.documentElement.classList.add('to-other')
