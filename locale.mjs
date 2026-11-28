export function notice(english,spanish) {
  const error=new Error(english);
  error.es=spanish;
  return error;
}
let language="en";
export function text(en,es){return language==="es" && es ? es : en;}

export function setupLanguage(onChange=()=>{}) {
  const key="hydra-language:"+new URL("./",location.href).pathname;
  const select=document.getElementById("language");
  const entries=[];
  for(const node of document.querySelectorAll("[data-es]")) {
    entries.push({node,attr:node.dataset.attr,en:node.dataset.attr?node.getAttribute(node.dataset.attr):node.textContent,es:node.dataset.es});
  }
  function apply(value) {
    language=value==="es"?"es":"en"; document.documentElement.lang=language;select.value=language;
    for(const {node,attr,en,es} of entries) {
      if(attr) node.setAttribute(attr,text(en,es)); else node.textContent=text(en,es);
    }
    onChange();
  }
  let saved;
  try {saved=localStorage.getItem(key);} catch {}
  select.onchange=()=>{
    apply(select.value);
    try {localStorage.setItem(key,language);} catch {}
  };
  apply(saved);
}
