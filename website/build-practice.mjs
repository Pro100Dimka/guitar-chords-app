// The app models are emitted before this module is imported by build.mjs.
import { selectedChordShape } from "./dist/chord-model.js";
import { guitarTunings, noteNames } from "./dist/tuner-assets/tunings.js";

const chords = [
  ["Am","C G Em","Залиш вказівний палець на першому ладу другої струни під час переходу до C.","При переходе к C оставь указательный палец на первом ладу второй струны.","Keep your index finger on the first fret of the B string as you move to C."],
  ["C","Am Dm G","Почни з п’ятої струни. Зігни безіменний палець так, щоб четверта струна звучала чисто.","Начни с пятой струны. Согни безымянный палец так, чтобы четвёртая струна звучала чисто.","Start on the A string. Arch your ring finger so the D string rings clearly."],
  ["G","D Em C","Порівняй звучання обох крайніх струн на третьому ладу. Обидві мають звучати як соль.","Сравни крайние струны на третьем ладу. На обеих должна звучать нота соль.","Check the outer strings at fret three. Both should sound a G, two octaves apart."],
  ["Em","C G D","Затисни п’яту та четверту струни на другому ладу. Перевір, чи третя струна звучить відкрито.","Зажми пятую и четвёртую струны на втором ладу. Проверь, что открытая третья струна звучит чисто.","Fret the A and D strings at fret two. Check that your fingers leave the open G string clear."],
  ["D","G A G","Почни з відкритої четвертої струни. Уникай двох найтовстіших струн.","Начни с открытой четвёртой струны. Пропусти две самые толстые струны.","Start on the open D string. Use a short downstroke to avoid both bass strings."],
  ["Dm","G C Am","Перейди від D до Dm. На першій струні замість другого ладу зіграй перший.","Сравни D и Dm. На первой струне вместо второго лада сыграй первый.","Compare D with Dm. Lower the high E string from fret two to fret one and listen to the change."],
  ["A","D E D","Розмісти три пальці на другому ладу. Не заглуши відкриту першу струну.","Поставь три пальца на втором ладу. Не заглуши открытую первую струну.","Fit three fingertips into fret two. Leave room for the open high E string to ring."],
  ["E","A D A","Зіграй Em, потім затисни третю струну на першому ладу. Послухай, як мінор стає мажором.","Сыграй Em, затем зажми третью струну на первом ладу. Послушай, как минор становится мажором.","Play Em, then fret the G string at fret one. Listen to the change from minor to major."],
  ["F","C Dm Am","Постав баре біля першого ладового поріжка. Перевір окремо шосту, другу та першу струни.","Поставь баррэ у первого ладового порожка. Отдельно проверь шестую, вторую и первую струны.","Place your barre just behind the first fret wire. Check the low E, B and high E strings separately."],
];
const tunings = [
  ["standard","Почни з шостої струни. Перевір відкриті першу й шосту струни, між ними дві октави.","Начни с шестой струны. Проверь открытые первую и шестую струны, между ними две октавы.","Start on the low E. Check the two outer strings, which should sound two octaves apart."],
  ["dropD","Зі стандартного строю опусти лише шосту струну на тон. Вона звучатиме на октаву нижче за четверту.","Из стандартного строя опусти только шестую струну на тон. Она прозвучит на октаву ниже четвёртой.","Lower only the sixth string by a whole step from standard. It should sound an octave below the open D string."],
  ["dropC","Від стандартного строю опусти струни з першої по п’яту на тон, а шосту на два тони.","От стандартного строя опусти струны с первой по пятую на тон, а шестую на два тона.","From standard, lower strings one through five by a whole step and the sixth string by two whole steps."],
  ["openG","Опусти шосту, п’яту та першу струни на тон. Відкрита п’ята струна задає основний тон соль.","Опусти шестую, пятую и первую струны на тон. Открытая пятая струна задаёт основной тон соль.","Lower strings six, five and one by a whole step. Strum from the fifth string to hear G in the bass."],
  ["openD","Опусти шосту, другу й першу струни на тон, а третю на пів тону. Відкриті струни утворюють ре мажор.","Опусти шестую, вторую и первую струны на тон, а третью на полтона. Открытые струны образуют ре мажор.","Lower strings six, two and one by a whole step and the third by a half step. Strum all six for D major."],
  ["dadgad","Опусти шосту, другу й першу струни на тон. Зіграй разом відкриті четверту, третю та другу струни.","Опусти шестую, вторую и первую струны на тон. Сыграй вместе открытые четвёртую, третью и вторую струны.","Lower strings six, two and one by a whole step. Play the open D, G and A strings together to hear the suspended chord."],
];
const copy = {
  uk: ["Акорд % на гітарі","Тюнер для строю %","Як зіграти %","Як налаштувати гітару в %","Лади від шостої струни до першої. 0 означає відкриту струну, × означає пропуск.","Від найтовстішої струни до найтоншої","Зіграй по одному такту кожного акорду під метроном.","Аплікатури та вправи","Гітарні строї","Метроном"],
  ru: ["Аккорд % на гитаре","Тюнер для строя %","Как сыграть %","Как настроить гитару в %","Лады от шестой струны к первой. 0 означает открытую струну, × означает пропуск.","От самой толстой струны до самой тонкой","Сыграй по одному такту каждого аккорда под метроном.","Аппликатуры и упражнения","Гитарные строи","Метроном"],
  en: ["% guitar chord","% guitar tuner","How to play %","How to tune your guitar to %","Frets from low E to high E. Play 0 open and skip ×.","From the thickest to the thinnest string","Practise one bar per chord with the metronome.","Chord shapes and exercises","Guitar tunings","Metronome"],
};
export function practice(lang, page) {
  const text = copy[lang];
  if (!text || !["chords","tuner"].includes(page)) return [];
  const isChord = page === "chords";
  return (isChord ? chords : tunings).map(row => {
    const key = row[0], tuning = guitarTunings[key];
    const label = isChord ? key : tuning.label;
    const route = page + "/" + key.replace(/([a-z])([A-Z])/g,"$1-$2").toLowerCase();
    const tip = row[(isChord ? 2 : 1) + ["uk","ru","en"].indexOf(lang)];
    const sequence = isChord ? [key,...row[1].split(" ")] : [];
    const pattern = isChord
      ? selectedChordShape(key).frets.map(n => n ?? "×").join(" · ")
      : tuning.notes.map(n => noteNames[n % 12] + (Math.floor(n/12)-1)).join(" · ");
    const heading = text[isChord ? 0 : 1].replace("%",label);
    const title = heading + (isChord ? " | " + text[7] : " | " + pattern) + " | FreeTune";
    return {key, label, route, tip, sequence, pattern, heading, title,
      instruction:text[isChord ? 2 : 3].replace("%",label),
      caption:text[isChord ? 4 : 5], exercise:text[6], metro:text[9],
      group:text[isChord ? 7 : 8]};
  });
}
