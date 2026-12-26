// Écrit history.json : 400 écoutes inventées des 12 artistes publics de l'évaluation, sur 6 ans.
// Aucune donnée réelle. Usage : node test/fixtures/make-history.js
import { writeFile } from "node:fs/promises";
import { mulberry32 } from "../random.js";

const SONGS = {
  Vulfpeck: ["Dean Town", "Back Pocket", "Animal Spirits", "1612", "Wait for the Moment"],
  CASIOPEA: ["Asayake", "Galactic Funk", "Time Limit", "Take Me", "Domino Line"],
  "Steely Dan": ["Peg", "Do It Again", "Aja", "Reelin' In the Years", "Dirty Work"],
  Extreme: ["More Than Words", "Get the Funk Out", "Hole Hearted", "Rise", "Decadence Dance"],
  "Steel Pulse": ["Steppin' Out", "Roller Skates", "Ku Klux Klan", "Chant a Psalm", "Your House"],
  "King Tubby": ["King Tubby Meets Rockers Uptown", "Dub Fever", "Roots of Dub", "African Roots", "Dub Magnificent"],
  "MF DOOM": ["Doomsday", "Rapp Snitch Knishes", "One Beer", "Hoe Cakes", "Beef Rapp"],
  IAM: ["Petit frère", "Demain, c'est loin", "Je danse le Mia", "Samuraï", "Nés sous la même étoile"],
  "Massive Attack": ["Teardrop", "Angel", "Unfinished Sympathy", "Inertia Creeps", "Safe from Harm"],
  "Evan Call": ["Violet Snow", "A Doll's Beginning", "Zoltraak", "Time Flows Ever Onward", "Journey of a Lifetime"],
  "Borislav Slavov": ["Down by the River", "I Want to Live", "The Power", "Raphael's Final Act", "Weeping Dawn"],
  ヨルシカ: ["ただ君に晴れ", "だから僕は音楽を辞めた", "春泥棒", "花に亡霊", "晴る"],
};
const END = Date.UTC(2026, 11, 1);
const DAY = 86_400_000;
const random = mulberry32(2026);
const names = Object.keys(SONGS);

const plays = Array.from({ length: 400 }, () => {
  const artist = names[Math.floor(random() ** 1.5 * names.length)];
  const title = SONGS[artist][Math.floor(random() * SONGS[artist].length)];
  const at = Math.floor(END - random() ** 1.5 * 6 * 365 * DAY);
  const ms = random() < 0.15 ? 12_000 : 210_000; // une écoute sur sept est passée
  return { artist, title, at, ms };
}).sort((a, b) => a.at - b.at);
await writeFile(
  new URL("history.json", import.meta.url),
  `[\n${plays.map((play) => `  ${JSON.stringify(play)}`).join(",\n")}\n]\n`,
);
