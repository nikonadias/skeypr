# Design principles

First draft, 2026-12-28, for the maintainers to correct.

How Skeypr looks and behaves. The tokens live in `app/src/theme/skeypr.ts`. Change a color, a font or a face there and nowhere else.

## The look

- A black canvas in dark mode and its own light canvas in light mode. Every surface and ink color has both faces.
- The week is a heptagon and the day is a shape. Time has a form before it has a list.
- Serif headers, one wordmark face, green as the accent.

## Principles, for when a choice is close

1. **The shape carries the meaning.** A person should read the day from its form before reading a word.
2. **Legible on every color.** Ink on an event is chosen by contrast, never fixed. A test holds this.
3. **An input is always near.** Speaking or typing a thought should be possible from where you are.
4. **Few steps.** Three taps to an action is the target and four is the ceiling.
5. **Every sheet can be left.** A clear way back, with nothing lost.
6. **Motion explains.** It shows where something went. It does not decorate.
7. **Everyone can use it.** A shape needs a spoken label. A control inside a card stays reachable on its own.
8. **Honest states.** Empty, offline, not signed in and failed each look like what they are.

## Words

- Short and plain. A label says what the thing does.
- An approval says who is asking, what will change and what stays the same.
- When a feature goes, its words go with it.

## Before you call a screen done

- [ ] Looked at in dark and in light.
- [ ] Looked at on a small phone and a large one, and on iPad if it shows there.
- [ ] Looked at with a full day, because an empty one hides the problems. `app/scripts/seed-simulator.mjs` makes one.
- [ ] Read aloud with VoiceOver.
