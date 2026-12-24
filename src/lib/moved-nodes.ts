// Some translators and browser add-ons swap a page's text for their own
// wrapped copy, even when asked not to. The app then asks the browser to remove
// or insert next to text that has moved, which is an error, and the page is
// lost. This runs before the app starts and finds where the text went instead:
// its wrapper if it has one, or nothing to do if it's gone. Calls that would
// have worked are passed straight through, untouched.

export const movedNodesScript = `(function(){try{var P=Node.prototype,rm=P.removeChild,ins=P.insertBefore;
function at(parent,n){while(n&&n.parentNode!==parent)n=n.parentNode;return n||null}
P.removeChild=function(c){if(c&&c.nodeType&&c.parentNode!==this){var w=at(this,c);if(w)rm.call(this,w);return c}return rm.apply(this,arguments)};
P.insertBefore=function(n,r){if(r&&r.nodeType&&r.parentNode!==this)return ins.call(this,n,at(this,r));return ins.apply(this,arguments)};
}catch(e){}})();`;
