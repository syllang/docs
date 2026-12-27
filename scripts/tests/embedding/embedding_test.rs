use std::error::Error;
use syl_session::hardware::{HardwareIndex, InspectOptions};
use syl_session::{AnalysisHost, AnalysisSnapshot, CancellationToken, DocumentUri, DocumentVersion};

fn output_width(snapshot: &AnalysisSnapshot) -> Result<u32, Box<dyn Error>> {
    let token = CancellationToken::new();
    let index = HardwareIndex::build(snapshot, Some("Link"), &token)?;
    let options = InspectOptions {
        signal: Some("Link.y".into()),
        ..InspectOptions::default()
    };
    let report = index.inspect(&options, &token)?;
    assert_eq!(report.signals.len(), 1);
    let output = &report.signals[0];
    assert_eq!(output.id, "Link.y");
    assert_eq!(output.drivers[0].signal.as_deref(), Some("Link.x"));
    Ok(output.width)
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut host = AnalysisHost::new();
    let uri = DocumentUri::new("untitled:syl/link");
    let source = "cell Link(x: in UInt<8>) -> y: UInt<8> { y := x }";
    host.open_document(uri.clone(), source.into(), DocumentVersion::new(1));
    let saved = host.snapshot()?;
    assert_eq!(output_width(&saved)?, 8);

    host.update_document_at_version(&uri, source.replace("<8>", "<16>"), DocumentVersion::new(2))?;
    let edited = host.snapshot()?;
    let widths = (output_width(&saved)?, output_width(&edited)?);
    assert_eq!(widths, (8, 16));
    println!("Link.y before={} after={}", widths.0, widths.1);
    Ok(())
}
