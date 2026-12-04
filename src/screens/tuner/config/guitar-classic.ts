// src/tuner/config/guitar-classic.ts
import { IInstrument } from "@/@interfaces";
import GuitarIcon from "./icons/guitar";

const guitsClassic: IInstrument = {
  Icon: GuitarIcon,
  stringNotes: [
    {
      name: "E",
      thickness: 4,
      baseColor: [0.78, 0.69, 0.48],
      octave: 2
    },
    {
      name: "A",
      thickness: 3.5,
      baseColor: [0.78, 0.69, 0.48],
      octave: 2
    },
    {
      name: "D",
      thickness: 3,
      baseColor: [0.78, 0.69, 0.48],
      octave: 3
    },
    {
      name: "G",
      thickness: 2.5,
      baseColor: [0.78, 0.69, 0.48],
      octave: 3
    },
    {
      name: "B",
      thickness: 2,
      baseColor: [0.76, 0.79, 0.82],
      octave: 3
    },
    {
      name: "E",
      thickness: 1.5,
      baseColor: [0.8, 0.83, 0.86],
      octave: 4
    }
  ]
};
export default guitsClassic;
