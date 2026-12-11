/* Mobile web controls: existing editor commands, touch navigation and keyboard viewport. */
(() => {
  const mobile = matchMedia('(max-width: 720px)');
  const termInput = $('#termInput');
  function closeDrawer() { setMobileSidebar(false); }
  $('#mobileFiles').onclick = () => {
    if ($('#sidebar').classList.contains('force')) closeDrawer();
    else { document.activeElement?.blur(); switchView('explorer'); }
  };
  $('#mobileSidebarBackdrop').onclick = closeDrawer;
  $('#mobileRun').onclick = () => {closeDrawer();Promise.resolve(runActive()).finally(()=>document.activeElement?.blur());};
  $('#mobilePreview').onclick = () => {
    closeDrawer();document.activeElement?.blur();
    if (!$('#previewPane').classList.contains('hidden')) closePreview();
    else {togglePanel(false);openPreview();}
  };
  $('#mobileTerminal').onclick = () => {closeDrawer();togglePanel();};
  $('#mobileCommands').onclick = () => {closeDrawer();$('#paletteBtn').click();};
  $('#mobileTermSend').onclick = () => {
    termInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    termInput.focus();
  };
  $('#mobileCodeKeys').addEventListener('pointerdown',e=>{if(e.target.closest('button'))e.preventDefault();});
  $('#mobileCodeKeys').addEventListener('click',e=>{
    const button=e.target.closest('[data-code-key]');if(!button || editor.disabled)return;
    const action=button.dataset.codeKey,start=editor.selectionStart,end=editor.selectionEnd;
    if(action==='dismiss'){editor.blur();return;}
    if(action==='left'||action==='right'){
      const caret=Math.max(0,Math.min(editor.value.length,(action==='left'?start-1:end+1)));
      editor.setSelectionRange(caret,caret);
    }else{
      const pairs={tab:[' '.repeat(settings.tab),''],braces:['{','}'],parens:['(',')']};
      const [before,after]=pairs[action],selected=editor.value.slice(start,end);
      editor.setRangeText(before+selected+after,start,end,'end');
      editor.setSelectionRange(start+before.length,start+before.length+selected.length);
      editor.dispatchEvent(new Event('input',{bubbles:true}));
    }
    editor.focus();
  });
  function updateFocus(){document.body.classList.toggle('mobile-editing',mobile.matches&&document.activeElement===editor&&!editor.disabled);}
  document.addEventListener('focusin',updateFocus);
  document.addEventListener('focusout',()=>setTimeout(updateFocus,0));
  let frame=0;
  function updateViewport(){
    cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{
      document.documentElement.style.setProperty('--app-height',Math.round(window.visualViewport?.height||innerHeight)+'px');
      if(!mobile.matches){document.body.classList.remove('mobile-sidebar-open','mobile-editing');$('#sidebar').classList.remove('force');}
    });
  }
  mobile.addEventListener('change',()=>{applySettings();syncHighlight();updateFocus();updateViewport();});
  window.visualViewport?.addEventListener('resize',updateViewport);
  window.addEventListener('resize',updateViewport);
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&mobile.matches)closeDrawer();});
  updateViewport();
})();
