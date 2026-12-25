// The pictures on the court cards. The table is redrawn after every move, and a browser may treat the
// new <img> elements as not loaded yet: the faces would flash. So loaded images are used again.
// <court-picture name="CK"> takes one when it enters the page and gives it back when it leaves.

import { COURT_CARDS } from './cards.ts';

const SPARE = 4; // two halves, in the hand and once more on the table or in a dialog
const idle = new Map<string, HTMLImageElement[]>(COURT_CARDS.map((name) => [name, []]));

async function create(name: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.alt = '';
  image.draggable = false;
  image.src = `./faces/${name}.webp`;
  await image.decode();
  return image;
}

class CourtPicture extends HTMLElement {
  private image: HTMLImageElement | undefined;

  connectedCallback(): void {
    const name = this.getAttribute('name')!;
    this.image = idle.get(name)!.pop();
    if (this.image) return this.replaceChildren(this.image);
    // not loaded yet: show it as soon as it is there
    create(name).then(
      (image) => {
        this.image = image;
        if (this.isConnected) this.replaceChildren(image);
        else this.disconnectedCallback();
      },
      () => {}, // reported by loadPictures; the corners still tell which card it is
    );
  }

  disconnectedCallback(): void {
    if (this.image) idle.get(this.getAttribute('name')!)!.push(this.image);
    this.image = undefined;
  }
}

export async function loadPictures(): Promise<void> {
  customElements.define('court-picture', CourtPicture);
  await Promise.all(
    COURT_CARDS.map(async (name) => {
      for (let i = 0; i < SPARE; i++) idle.get(name)!.push(await create(name));
    }),
  );
}
