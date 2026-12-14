use tract_onnx::prelude::*;
fn main() -> TractResult<()> {
    let args: Vec<_> = std::env::args().collect();
    ensure!(
        args.len() == 3,
        "Usage: freetune-beat-model-converter input.onnx output.nnef.tar"
    );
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
    tract_nnef::nnef().write_to_tar(&model, std::fs::File::create(&args[2])?)?;
    Ok(())
}
