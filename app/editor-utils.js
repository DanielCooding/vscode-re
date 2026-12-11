/* Editor navigation geometry is shared by drawing, pointer input and issue markers. */
window.MiniCodeEditorUtils=Object.freeze({
  minimapLayout(lineCount,trackHeight,visibleLines,scrollRatio){
    lineCount=Math.max(1,lineCount);const top=12;
    const available=Math.max(1,trackHeight-top*2);
    const height=Math.min(available,lineCount*3);
    const sampleCount=Math.min(lineCount,900,Math.max(1,Math.floor(height/2)));
    const thumbHeight=Math.min(height,Math.max(20,height*Math.min(1,visibleLines/lineCount)));
    const thumbTop=top+Math.max(0,Math.min(1,scrollRatio))*(height-thumbHeight);
    return {top,height,lineCount,sampleCount,thumbHeight,thumbTop};
  },
  minimapLineAt(y,layout){return Math.max(1,Math.min(layout.lineCount,Math.floor((y-layout.top)/layout.height*layout.lineCount)+1));},
  diagnosticSummary(diagnostics,path){
    const issues=diagnostics.filter(d=>d.path===path);
    return {issues,errors:issues.filter(d=>d.sev==='error').length,warnings:issues.filter(d=>d.sev==='warn').length};
  }
});
