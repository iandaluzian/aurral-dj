import assert from "node:assert/strict";
import { test } from "node:test";
import {
  composedBy,
  composerId,
  composerOf,
  nonLatin,
  norm,
  SHORT_SONG_SECONDS,
  sameWork,
  songKey,
  usable,
} from "../../lib/text.js";

test("norm ignore accents, ponctuation, parenthèses et versions", () => {
  assert.equal(norm("Beyoncé"), "beyonce");
  assert.equal(norm("Peg (Live)"), "peg");
  assert.equal(norm("Peg - 2010 Remaster"), "peg");
  assert.equal(norm("Tom & Jerry's"), "tomjerrys");
  assert.equal(norm(undefined), "");
});

test("norm garde les écritures non latines", () => {
  assert.equal(norm("ヨルシカ"), "ヨルシカ");
  assert.equal(norm("だから僕は音楽を辞めた"), norm("だから僕は音楽を辞めた"));
});

test("songKey a la forme enregistrée par la version 0.3.1", () => {
  assert.equal(songKey("Steely Dan", "Peg (Remastered)"), "steelydan|peg");
});

test("nonLatin repère les noms à romaniser", () => {
  assert.equal(nonLatin("ヨルシカ"), true);
  assert.equal(nonLatin("Beyoncé & Jay-Z"), false);
});

const song = (title, seconds = 200, artist = "Un groupe") => ({ title, seconds, artist });

test("20 vrais titres passent", () => {
  for (const title of [
    "Live and Let Die",
    "Live Forever",
    "Mix Tape Memories",
    "Coverdale Blues",
    "Undercover of the Night",
    "Session Man",
    "Demolition Man",
    "Cover Me Up",
    "Intro to Love",
    "Edited Dreams",
    "Peg",
    "Peg - 2010 Remaster",
    "Teardrop (Remastered 2019)",
    "Acoustic Alchemy",
    "Alternate Ending",
    "Kid Charlemagne [Remastered]",
    "だから僕は音楽を辞めた",
    "Dub Fever",
    "Midnight Rendezvous (feat. A Friend)",
    "Skittles and Rain",
  ])
    assert.equal(usable(song(title)), true, title);
});

test("21 titres sans intérêt sont écartés", () => {
  for (const title of [
    "Peg (Live)",
    "Peg - Live at the Forum",
    "Peg (2009 Mix)",
    "Peg - 2009 Mix",
    "Christmas in L.A.",
    "Jingle Bells",
    "Peg (previously unreleased alternate mix)",
    "Previously Unreleased Jam",
    "Peg [Instrumental]",
    "Peg (Demo)",
    "Peg (Karaoke Version)",
    "Peg (Radio Edit)",
    "Peg - Piano Version",
    "Peg (Acoustic)",
    "Peg (Re-recorded)",
    "Peg (Sped Up)",
    "Greatest Hits Medley",
    "Interlude",
    "A Tribute to Peg",
    "Peg (Outtake)",
    "Peg (Ao Vivo)",
  ])
    assert.equal(usable(song(title)), false, title);
});

test("durée, artiste et Noël", () => {
  assert.equal(usable(song("Peg", 119)), false);
  assert.equal(usable(song("Peg", 119), { minimum: SHORT_SONG_SECONDS }), true);
  assert.equal(usable(song("Peg", 541)), false);
  assert.equal(usable(song("Peg", 200, "Karaoke Universe")), false);
  assert.equal(usable({ title: "Peg", seconds: 200 }), false);
  assert.equal(usable(song("Christmas in L.A."), { christmas: true }), true);
});

test("sameWork : la même œuvre par deux interprètes, pas deux morceaux d'une même suite", () => {
  assert.ok(sameWork("Canon in D", "Canon & Gigue in D Major, P. 37 : Pachelbel: Canon"));
  assert.ok(!sameWork("Swan Lake, Op. 20: No. 1", "Swan Lake, Op. 20: Valse"));
  assert.ok(!sameWork("I Want You", "I Want You Back"));
  assert.ok(!sameWork("Mambo No. 5", "Love Potion No. 9"));
  // Trouvés trois fois dans le même bloc en 0.7.0
  assert.ok(sameWork("Canon in D Major", "Pachelbel: Canon in D Major, P.37"));
  assert.ok(sameWork("Gnossienne No.1", "Satie: Gnossienne No. 1 (Arr. Dyens for Guitar)"));
  assert.ok(sameWork("Gnossienne No.1", "Gnossienne n°1"));
  assert.ok(sameWork("Trois Gymnopédies: No. 1, Lent et douloureux", "Satie / Orch. Ducros: Gymnopédie No. 1"));
  assert.ok(
    sameWork(
      'La traviata / Act 2 : Verdi: La traviata / Act 2: "Lunge da lei", Op. 1',
      'La traviata / Act II : Verdi: La traviata / Act II: "Lunge da lei", Op. 1',
    ),
  );
  assert.ok(sameWork("Für Alina : Pärt: Für Alina: Für Alina", "Pärt: Für Alina (Version 1)"));
  assert.ok(!sameWork("Gnossienne No.1", "Gnossiennes : Satie: Gnossiennes: No. 3, Lent"));
});

test("le compositeur est lu dans les titres au nom des interprètes", () => {
  assert.equal(composerOf("Requiem, K. 626 : Mozart: Requiem, K. 626 - Lacrimosa"), "mozart");
  assert.equal(composerOf("Cello Suite No. 1 : J.S. Bach: Cello Suite No. 1"), "bach");
  assert.equal(composerOf("Nabucco / Act II : Verdi: Nabucco / Act II: Tu sul labbro"), "verdi");
  assert.equal(composerOf("Hysteria"), "");
  assert.ok(composedBy("Rachmaninoff: Piano Concerto No. 2", "Sergei Rachmaninov"));
  assert.ok(!composedBy("Mahler: Symphony No. 5", "Edward Elgar"));
  assert.equal(composerId("Camille Saint-Saëns"), 7692);
  assert.equal(composerId("Camille Saint-Saens"), 7692);
  assert.equal(composerId("Richard Wagner"), 10523);
  assert.equal(composerId("Nikolai Rimsky-Korsakov"), 437166);
  for (const name of ["Rachmaninoff", "Sergei Rachmaninov", "Sergey Rachmaninow"])
    assert.equal(composerId(name), 191347, name);
});

test("les chants de Noël sans le mot « Noël » attendent qu'on les demande", () => {
  for (const title of [
    "O Holy Night",
    "Angels We Have Heard On High",
    "Carol of the Bells",
    "Santa Baby",
    "Sleigh Ride",
    "Rudolph The Red-Nosed Reindeer",
    "Adeste Fideles",
    "Santa Tell Me",
    "What Are You Doing New Year’s Eve",
    "Noche De Paz",
  ])
    assert.equal(usable({ title, artist: "Andrea Bocelli", seconds: 200 }), false, title);
  for (const title of [
    "Oh Carol",
    "Holy",
    "Snow (Hey Oh)",
    "Silent Lucidity",
    "Santa Monica",
    "Santa Fe",
    "My Favorite Things",
    "La Santa",
    "Mi Santa (feat. Tomatito)",
    "Santa",
    "Pesao (feat. Cartel de Santa)",
    "Santa De Mi Devoción",
    "Mi Pueblo Natal",
    "Cold Outside",
  ])
    assert.equal(usable({ title, artist: "Neil Sedaka", seconds: 200 }), true, title);
  const joy = { title: "Joy To The World", seconds: 200 };
  assert.equal(usable({ ...joy, artist: "Three Dog Night" }), true, "le tube de 1971");
  assert.equal(usable({ ...joy, artist: "Yo-Yo Ma" }), false);
});
