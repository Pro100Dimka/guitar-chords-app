use tract_onnx::prelude::*;
fn main() -> TractResult<()> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 4 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Usage: freetune-beat-model-converter input.onnx output.nnef.tar LICENSE",
        )
        .into());
    }
    let mut model = tract_onnx::onnx()
        .model_for_path(&args[1])?
        .with_input_fact(0, f32::fact([1, 1500, 128]).into())?
        .into_typed()?
        .into_decluttered()?;
    let nodes: Vec<_> = model
        .nodes()
        .iter()
        .filter(|n| n.op().name() == "GeluExact")
        .map(|n| n.id)
        .collect();
    eprintln!("expanding {} GeluExact nodes", nodes.len());
    for id in nodes {
        let input = model.node(id).inputs[0];
        let rank = model.outlet_fact(input)?.rank();
        let mut patch = TypedModelPatch::default();
        let x = patch.tap_model(&model, input)?;
        let c = patch.add_const(
            "scale",
            Tensor::from_shape(&vec![1; rank], &[2f32.sqrt().recip()])?,
        )?;
        let scaled =
            patch.wire_node("scaled", tract_onnx::tract_core::ops::math::mul(), &[x, c])?[0];
        let erf = patch.wire_node("erf", tract_onnx::tract_core::ops::math::erf(), &[scaled])?[0];
        let one = patch.add_const("one", Tensor::from_shape(&vec![1; rank], &[1f32])?)?;
        let sum = patch.wire_node("sum", tract_onnx::tract_core::ops::math::add(), &[erf, one])?[0];
        let half = patch.add_const("half", Tensor::from_shape(&vec![1; rank], &[0.5f32])?)?;
        let hx = patch.wire_node(
            "half-x",
            tract_onnx::tract_core::ops::math::mul(),
            &[x, half],
        )?[0];
        let out = patch.wire_node("out", tract_onnx::tract_core::ops::math::mul(), &[hx, sum])?[0];
        patch.shunt_outside(&model, id.into(), out)?;
        patch.apply(&mut model)?;
    }
    model.compact()?;
    // Carry the complete weights license inside the embedded archive, so
    // both mobile binaries distribute the notice with their copy of the model.
    let license = std::fs::read_to_string(&args[3])?;
    let notice = license
        .lines()
        .map(|line| format!("# {line}\n"))
        .collect::<String>();
    let mut bytes = Vec::new();
    tract_nnef::nnef().write_to_tar(&model, &mut bytes)?;
    let mut source = tar::Archive::new(std::io::Cursor::new(bytes));
    let mut output = tar::Builder::new(std::fs::File::create(&args[2])?);
    for entry in source.entries()? {
        let mut entry = entry?;
        let mut header = entry.header().clone();
        if entry.path()?.ends_with("graph.nnef") {
            let mut graph = notice.as_bytes().to_vec();
            std::io::Read::read_to_end(&mut entry, &mut graph)?;
            header.set_size(graph.len() as u64);
            header.set_cksum();
            output.append(&header, std::io::Cursor::new(graph))?;
        } else {
            output.append(&header, &mut entry)?;
        }
    }
    output.finish()?;
    Ok(())
}
