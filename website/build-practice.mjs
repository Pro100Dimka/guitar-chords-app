// The app models are emitted before this module is imported by build.mjs.
import { selectedChordShape } from "./dist/chord-model.js";
import { guitarTunings, noteNames, noteLabel } from "./dist/tuner-assets/tunings.js";

const chords = [
  ["A","D E D","Розмісти три пальці на другому ладу. Не заглуши відкриту першу струну.","Поставь три пальца на втором ладу. Не заглуши открытую первую струну.","Fit three fingertips into fret two. Leave room for the open high E string to ring."],
  ["Am","C G Em","Залиш вказівний палець на першому ладу другої струни під час переходу до C.","При переходе к C оставь указательный палец на первом ладу второй струны.","Keep your index finger on the first fret of the B string as you move to C."],
  ["A7","D G D","Залиш третю струну відкритою. Порівняй її звучання з акордом A.","Оставь третью струну открытой. Сравни её звучание с аккордом A.","Let the open G string ring between the two fretted strings. Compare it with A."],
  ["Am7","D7 G C","Зіграй відкриту третю струну між затиснутими четвертою та другою.","Сыграй открытую третью струну между зажатыми четвёртой и второй.","Pick the open G string between the fretted D and B strings."],
  ["Bm","G D A","Затисни баре на другому ладу від п’ятої струни. Перевір першу струну окремо.","Поставь баррэ на втором ладу от пятой струны. Проверь первую струну отдельно.","Barre from the fifth string at fret two. Check that the high E string rings clearly."],
  ["C","Am Dm G","Почни з п’ятої струни. Зігни безіменний палець так, щоб четверта струна звучала чисто.","Начни с пятой струны. Согни безымянный палец так, чтобы четвёртая струна звучала чисто.","Start on the A string. Arch your ring finger so the D string rings clearly."],
  ["Cmaj7","Am7 Dm7 G7","З акорду C відпусти другу струну. Дай двом тонким струнам звучати разом.","Из аккорда C отпусти вторую струну. Дай двум тонким струнам звучать вместе.","Lift the finger on the B string from C major. Let both treble strings ring open."],
  ["D","G A G","Почни з відкритої четвертої струни. Уникай двох найтовстіших струн.","Начни с открытой четвёртой струны. Пропусти две самые толстые струны.","Start on the open D string. Use a short downstroke to avoid both bass strings."],
  ["Dm","G C Am","Перейди від D до Dm. На першій струні замість другого ладу зіграй перший.","Сравни D и Dm. На первой струне вместо второго лада сыграй первый.","Compare D with Dm. Lower the high E string from fret two to fret one and listen to the change."],
  ["D7","G C G","Почни з четвертої струни. Під час переходу в G послухай, як змінюється верхня нота.","Начни с четвёртой струны. При переходе в G послушай, как меняется верхняя нота.","Start on the fourth string. Listen to the top note as you resolve to G."],
  ["Dm7","G7 Cmaj7 Am7","Затисни дві тонкі струни одним пальцем на першому ладу. Перевір кожну окремо.","Зажми две тонкие струны одним пальцем на первом ладу. Проверь каждую отдельно.","Barre the two thinnest strings at fret one. Check each separately."],
  ["E","A D A","Зіграй Em, потім затисни третю струну на першому ладу. Послухай, як мінор стає мажором.","Сыграй Em, затем зажми третью струну на первом ладу. Послушай, как минор становится мажором.","Play Em, then fret the G string at fret one. Listen to the change from minor to major."],
  ["Em","C G D","Затисни п’яту та четверту струни на другому ладу. Перевір, чи третя струна звучить відкрито.","Зажми пятую и четвёртую струны на втором ладу. Проверь, что открытая третья струна звучит чисто.","Fret the A and D strings at fret two. Check that your fingers leave the open G string clear."],
  ["E7","Am Dm Am","Підніми палець із четвертої струни в акорді E, щоб почути відкриту ре.","Сними палец с четвёртой струны в аккорде E, чтобы услышать открытую ре.","From E major, release the fourth string to bring out the open D."],
  ["Em7","Am7 D7 G","Затисни лише п’яту струну на другому ладу. Зіграй усі шість струн по черзі.","Зажми только пятую струну на втором ладу. Сыграй все шесть струн по очереди.","Fret only the A string at fret two. Pick all six strings one at a time."],
  ["F","C Dm Am","Постав баре біля першого ладового поріжка. Перевір окремо шосту, другу та першу струни.","Поставь баррэ у первого ладового порожка. Отдельно проверь шестую, вторую и первую струны.","Place your barre just behind the first fret wire. Check the low E, B and high E strings separately."],
  ["G","D Em C","Порівняй звучання обох крайніх струн на третьому ладу. Обидві мають звучати як соль.","Сравни крайние струны на третьем ладу. На обеих должна звучать нота соль.","Check the outer strings at fret three. Both should sound a G, two octaves apart."],
  ["G7","C Dm G7","Зіграй першу струну на першому ладу, потім відкриту в C. Почуй перехід фа в мі.","Сыграй первую струну на первом ладу, затем открытую в C. Услышь переход фа в ми.","Play the high E string at fret one, then open in C. Listen for F falling to E."],
];
const tunings = [
  ["standard","Почни з шостої струни. Перевір відкриті першу й шосту струни, між ними дві октави.","Начни с шестой струны. Проверь открытые первую и шестую струны, между ними две октавы.","Start on the low E. Check the two outer strings, which should sound two octaves apart."],
  ["halfStep","Опусти кожну струну на пів тону. На тюнері D♯ та E♭ означають той самий звук.","Опусти каждую струну на полтона. На тюнере D♯ и E♭ обозначают один звук.","Lower every string one semitone. The tuner shows D♯ for E♭."],
  ["standardD","Опусти всі струни на тон. Перевір крайні струни за нотами D2 і D4.","Опусти все струны на тон. Проверь крайние струны по нотам D2 и D4.","Tune each string down a whole step. Check the outer strings against D2 and D4."],
  ["dropD","Зі стандартного строю опусти лише шосту струну на тон. Вона звучатиме на октаву нижче за четверту.","Из стандартного строя опусти только шестую струну на тон. Она прозвучит на октаву ниже четвёртой.","Lower only the sixth string by a whole step from standard. It should sound an octave below the open D string."],
  ["dropC","Від стандартного строю опусти струни з першої по п’яту на тон, а шосту на два тони.","От стандартного строя опусти струны с первой по пятую на тон, а шестую на два тона.","From standard, lower strings one through five by a whole step and the sixth string by two whole steps."],
  ["dropB","Почни зі строю Drop C та опусти всі струни ще на пів тону.","Начни со строя Drop C и опусти все струны ещё на полтона.","Start from Drop C and lower every string by one more semitone."],
  ["doubleDropD","Від Drop D опусти першу струну з E4 до D4. Середні чотири залиш без змін.","От Drop D опусти первую струну с E4 до D4. Средние четыре оставь без изменений.","From Drop D lower the high E to D4. Keep the four middle strings unchanged."],
  ["openD","Опусти шосту, другу й першу струни на тон, а третю на пів тону. Відкриті струни утворюють ре мажор.","Опусти шестую, вторую и первую струны на тон, а третью на полтона. Открытые струны образуют ре мажор.","Lower strings six, two and one by a whole step and the third by a half step. Strum all six for D major."],
  ["openDm","У строї Open D опусти третю струну з F♯ до F та послухай мінорний акорд.","В строе Open D опусти третью струну с F♯ до F и послушай минорный аккорд.","From Open D lower the third string from F♯ to F. Strum the open minor chord."],
  ["openG","Опусти шосту, п’яту та першу струни на тон. Відкрита п’ята струна задає основний тон соль.","Опусти шестую, пятую и первую струны на тон. Открытая пятая струна задаёт основной тон соль.","Lower strings six, five and one by a whole step. Strum from the fifth string to hear G in the bass."],
  ["openGm","Від Open G опусти другу струну з B до B♭. На індикаторі з’явиться A♯.","От Open G опусти вторую струну с B до B♭. На индикаторе появится A♯.","From Open G lower the second string from B to B♭. Look for A♯ on the display."],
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
    const frets = isChord ? selectedChordShape(key).frets : null;
    const pattern = isChord
      ? frets.map(n => n ?? "×").join(" · ")
      : tuning.notes.map(n => noteNames[n % 12] + (Math.floor(n/12)-1)).join(" · ");
    const heading = text[isChord ? 0 : 1].replace("%",label);
    const title = heading + (isChord ? " | " + text[7] : " | " + pattern) + " | FreeTune";
    return {key, label, route, tip, sequence, pattern, frets, heading, title,
      instruction:text[isChord ? 2 : 3].replace("%",label),
      caption:text[isChord ? 4 : 5], exercise:text[6], metro:text[9],
      group:text[isChord ? 7 : 8]};
  });
}

// Keep the examples in the existing help panels. Links lead to playable presets.
const examples = {
  uk: {
    home: "Налаштуй гітару в [стандартному строї](tuner/standard). Зіграй [Am](chords/am) і [C](chords/c) по чотири удари під [метроном](metronome).",
    tuner: "У [Drop D](tuner/drop-d) від стандартного строю змінюється лише шоста струна. В [Open D](tuner/open-d) відкриті струни разом утворюють акорд ре мажор. Для соль мажору вибери [Open G](tuner/open-g).",
    chords: "Порівняй [Am](chords/am) і [C](chords/c). Залиш вказівний палець на першому ладу другої струни. Потім додай [G](chords/g) і повернись до Am.",
    metronome: "Якщо перехід з [Am](chords/am) на [C](chords/c) дається важко, відведи по два такти на кожен акорд.",
    tabs: "Якщо ноти звучать не так, перевір [стандартний стрій](tuner/standard). У [Drop D](tuner/drop-d) нуль на нижній лінії означає ре замість мі.",
  },
  ru: {
    home: "Настрой гитару в [стандартном строе](tuner/standard). Сыграй [Am](chords/am) и [C](chords/c) по четыре удара под [метроном](metronome).",
    tuner: "В [Drop D](tuner/drop-d) по сравнению со стандартным строем меняется только шестая струна. В [Open D](tuner/open-d) открытые струны вместе дают аккорд ре мажор. Для соль мажора выбери [Open G](tuner/open-g).",
    chords: "Сравни [Am](chords/am) и [C](chords/c). Оставь указательный палец на первом ладу второй струны. Затем добавь [G](chords/g) и вернись к Am.",
    metronome: "Если переход с [Am](chords/am) на [C](chords/c) даётся тяжело, отведи по два такта на каждый аккорд.",
    tabs: "Если ноты звучат иначе, проверь [стандартный строй](tuner/standard). В [Drop D](tuner/drop-d) ноль на нижней линии означает ре вместо ми.",
  },
  en: {
    home: "Start in [standard tuning](tuner/standard). Strum [Am](chords/am) and [C](chords/c) for four beats each with the [metronome](metronome).",
    tuner: "From standard tuning, only the sixth string changes in [Drop D](tuner/drop-d). In [Open D](tuner/open-d), strumming the open strings gives you a D major chord. Try [Open G](tuner/open-g) for G major.",
    chords: "Compare [Am](chords/am) and [C](chords/c). Keep your index finger on the first fret of the B string. Then add [G](chords/g) and return to Am.",
    metronome: "If the switch from [Am](chords/am) to [C](chords/c) feels rushed, play each chord for two bars.",
    tabs: "If the pitches sound off, check [standard tuning](tuner/standard). In [Drop D](tuner/drop-d), a zero on the bottom line means D instead of E.",
  },
};
export function practiceExample(lang, page) {
  const text = examples[lang]?.[page || "home"];
  if (!text) return "";
  return '<p class="example">' + text.replace(/\[([^\]]+)\]\(([a-z/-]+)\)/g,
    '<a href="/' + lang + '/$2/">$1</a>') + '</p>';
}

export function tuningComparison(lang, key) {
  const standard = key === "standard";
  const from = standard ? "dropD" : "standard";
  const other = guitarTunings[from];
  const label = {
    uk: "Зміни від строю",
    ru: "Изменения относительно строя",
    en: "Changes from",
  }[lang];
  const changes = guitarTunings[key].notes.flatMap((pitch, i) => {
    const before = other.notes[i];
    return before === pitch ? [] : [`${6-i} · ${noteLabel(before)} → ${noteLabel(pitch)}`];
  });
  const route = standard ? "drop-d" : "standard";
  return [`${label} ${other.label}`,
    `${changes.join(" / ")}<br><a href="/${lang}/tuner/${route}/">${other.label}</a>`];
}
