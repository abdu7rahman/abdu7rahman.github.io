/* Click-to-play for the hardware run on the home page, so it plays in the page
   and the page still calls nobody until it is asked to.

   The markup is a plain link to the watch page with the poster inside it, so
   with this script absent or broken the click opens YouTube rather than doing
   nothing. With it, the first plain click swaps the link for a
   youtube-nocookie iframe that starts playing. Nothing is preconnected and no
   iframe exists until then: an embed present on load fetches from three Google
   domains and sets storage whether or not anyone watches, which is the
   opposite of what the analytics worker goes out of its way to do. */
(function () {
  "use strict";

  Array.prototype.forEach.call(document.querySelectorAll("a[data-embed]"), function (a) {
    a.addEventListener("click", function (ev) {
      // Ctrl, cmd, shift and middle-click all mean "somewhere else", and
      // swallowing them to play it here is the opposite of what was asked.
      if (ev.defaultPrevented || ev.button !== 0 ||
          ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();

      var f = document.createElement("iframe");
      f.className = "fig__frame";
      f.src = "https://www.youtube-nocookie.com/embed/" +
              encodeURIComponent(a.getAttribute("data-embed")) + "?autoplay=1&rel=0";
      f.title = a.getAttribute("data-embed-title") || "Video";
      f.allow = "accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture";
      f.setAttribute("allowfullscreen", "");
      f.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      a.parentNode.replaceChild(f, a);
      f.focus();
    });
  });
})();
