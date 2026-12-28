use xingji_lib::services::diff::extract_diff;
#[test]
fn probe() {
    let d = std::path::Path::new("/tmp/xingji-diff-probe");
    for (a,b,ext,label) in [("proposal_v1.docx","proposal_v2.docx","docx","docx-table"),("deck_v1.pptx","deck_v2.pptx","pptx","pptx"),("figure_v1.png","figure_v2.png","png","image")] {
        let from=std::fs::read(d.join(a)).unwrap(); let to=std::fs::read(d.join(b)).unwrap();
        let r=extract_diff(&from,&to,ext);
        println!("[{label}] added={} removed={} modified={} degraded={} limits={:?}", r.added.len(), r.removed.len(), r.modified.len(), r.degraded, r.limitations);
        for m in r.modified.iter().take(6) { println!("  MOD {} | {} => {}", m.locator, m.before.replace('\n',"\\n"), m.after.replace('\n',"\\n")); }
        for c in r.added.iter().take(4) { println!("  ADD {} | {}", c.locator, c.text.replace('\n',"\\n")); }
        for c in r.removed.iter().take(4) { println!("  DEL {} | {}", c.locator, c.text.replace('\n',"\\n")); }
    }
}
