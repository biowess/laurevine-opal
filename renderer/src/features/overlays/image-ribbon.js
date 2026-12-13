// Contextual "Image" ribbon tab builder (used by app/ribbon.js when an Opal image overlay is selected).
// Keeps ribbon.js concise and mirrors the Text Box contextual tab pattern using semantic tokens and shared .rbtn/.rapp controls.
import { clamp, h } from '../../core/dom.js';
import { DEFAULT_ADJUSTMENTS } from '../../models/overlay.js';
import { ASPECT_RATIOS, IMAGE_PRESET_LABELS, isDefaultCrop } from './image-crop.js';
import { PLACEMENTS } from './insert-ui.js';

const POSITIONS = PLACEMENTS.flat();

/**
 * Returns the ribbon group definitions and sync callback for the contextual Image tab.
 * `button` and `slider` are the shared ribbon builders passed from ribbon.js.
 */
export function buildImageGroups({ imageTool, button, register }) {
  const adjSlider = (label, key, min, max, step = 1, fmt = (v) => `${v}%`) => {
    const el = h('input', {
      type: 'range', min, max, step, value: 100, 'aria-label': label,
      oninput: () => {
        paint();
        if (key === 'opacity') imageTool()?.updateSelected({ opacity: clamp(el.valueAsNumber / 100, 0.1, 1) });
        else imageTool()?.updateSelected((c) => ({ adjustments: { ...(c.adjustments ?? DEFAULT_ADJUSTMENTS), [key]: el.valueAsNumber } }));
      },
    });
    const out = h('output', { class: 'rng__out' });
    const paint = () => { el.style.setProperty('--fill', `${((el.value - el.min) / (el.max - el.min)) * 100}%`); out.textContent = fmt(el.valueAsNumber); };
    register(el, {
      imgSync: (img, write) => {
        const v = key === 'opacity' ? Math.round((img.opacity ?? 1) * 100) : (img.adjustments?.[key] ?? 100);
        if (write) el.value = String(v);
        paint();
      },
    });
    return h('label', { class: 'rapp' }, h('span', { class: 'rapp__lbl' }, label), h('div', { class: 'rng' }, el, out));
  };

  const aspectSel = h('select', {
    class: 'input rimg__sel', title: 'Crop aspect ratio', 'aria-label': 'Crop aspect ratio',
    onchange: () => imageTool()?.setCropAspect(aspectSel.value),
  }, ASPECT_RATIOS.map(([v, l]) => h('option', { value: v }, l)));
  register(aspectSel, { imgSync: (_img, write) => { if (write) aspectSel.value = imageTool()?.cropAspect() ?? 'free'; } });

  const presetSel = h('select', {
    class: 'input rimg__sel', title: 'Color filter preset', 'aria-label': 'Color filter preset',
    onchange: () => imageTool()?.updateSelected((c) => ({ adjustments: { ...(c.adjustments ?? DEFAULT_ADJUSTMENTS), preset: presetSel.value } })),
  }, IMAGE_PRESET_LABELS.map(([v, l]) => h('option', { value: v }, l)));
  register(presetSel, { imgSync: (img, write) => { if (write) presetSel.value = img.adjustments?.preset ?? 'none'; } });

  const angleIn = h('input', {
    class: 'input rimg__num', type: 'number', min: -180, max: 180, step: 1, title: 'Rotation angle (°)', 'aria-label': 'Rotation angle in degrees',
    onchange: () => {
      const v = clamp(Number(angleIn.value) || 0, -180, 180);
      imageTool()?.updateSelected({ rotation: v });
    },
  });
  register(angleIn, { imgSync: (img, write) => { if (write) angleIn.value = String(Math.round(img.rotation ?? 0)); } });

  const widthIn = h('input', {
    class: 'input rimg__num', type: 'number', min: 1, max: 100, step: 1, title: 'Width (% of page)', 'aria-label': 'Image width percent of page',
    onchange: () => {
      const v = clamp(Number(widthIn.value) || 40, 1, 100);
      imageTool()?.setWidthPct(v);
    },
  });
  register(widthIn, { imgSync: (img, write) => { if (write) widthIn.value = String(imageTool()?.widthPctOf(img) ?? 40); } });

  const posSel = h('select', {
    class: 'input rimg__pos', title: 'Align on page', 'aria-label': 'Align image on page',
    onchange: () => { if (posSel.value) { imageTool()?.setPosition(posSel.value); posSel.value = ''; } },
  }, h('option', { value: '' }, 'Align on page…'), POSITIONS.map((p) => h('option', { value: p }, p)));

  const cropBtn = button({ l: 'Crop', i: 'crop', run: () => imageTool()?.toggleCrop(), imgPressed: () => Boolean(imageTool()?.isCropping()) }, true);
  const applyCropBtn = button({ l: 'Apply crop', i: 'check', run: () => imageTool()?.applyCrop(), imgOnlyCrop: true }, false);
  const resetCropBtn = button({ l: 'Reset crop', i: 'rotate-ccw', run: () => imageTool()?.resetCrop(), imgCanResetCrop: true }, false);

  const flipH = button({ l: 'Flip H', i: 'flip-horizontal', run: () => imageTool()?.flipSelected('x'), imgPressed: (img) => Boolean(img.flipX) }, false);
  const flipV = button({ l: 'Flip V', i: 'flip-vertical', run: () => imageTool()?.flipSelected('y'), imgPressed: (img) => Boolean(img.flipY) }, false);
  const rotL = button({ l: 'Rotate -90°', i: 'rotate-ccw', run: () => imageTool()?.rotateSelected(-90) }, false);
  const rotR = button({ l: 'Rotate +90°', i: 'rotate-cw', run: () => imageTool()?.rotateSelected(90) }, false);

  const resetTone = button({
    l: 'Reset tone', i: 'rotate-ccw',
    run: () => imageTool()?.updateSelected({ opacity: 1, adjustments: { ...DEFAULT_ADJUSTMENTS } }),
  }, false);

  const rgroup = (name, ...body) => h('div', { class: 'rgroup', role: 'group', 'aria-label': name },
    h('div', { class: 'rgroup__body' }, ...body),
    h('span', { class: 'rgroup__label' }, name));

  return [
    rgroup('Source',
      button({ l: 'Replace', i: 'arrow-left-right', run: () => imageTool()?.replaceSelected() }, true),
      h('div', { class: 'rstack' },
        button({ l: 'Reset all', i: 'rotate-ccw', run: () => imageTool()?.resetSelected() }, false),
        button({ l: 'Delete', i: 'trash-2', run: () => imageTool()?.removeSelected() }, false))),
    rgroup('Crop',
      cropBtn,
      h('div', { class: 'rimg__col' },
        aspectSel,
        h('div', { class: 'rimg__row' }, applyCropBtn, resetCropBtn))),
    rgroup('Adjust',
      h('div', { class: 'rapps' }, adjSlider('Bright', 'brightness', 50, 150), adjSlider('Contrast', 'contrast', 50, 150)),
      h('div', { class: 'rapps' }, adjSlider('Saturate', 'saturation', 0, 200), adjSlider('Opacity', 'opacity', 10, 100, 5)),
      h('div', { class: 'rimg__col' }, presetSel, resetTone)),
    rgroup('Transform',
      h('div', { class: 'rstack' }, rotL, rotR),
      h('div', { class: 'rstack' }, flipH, flipV),
      h('div', { class: 'rimg__col rimg__col--narrow' },
        h('label', { class: 'rimg__field' }, h('span', {}, 'Angle'), angleIn, h('span', { class: 'rimg__unit' }, '°')))),
    rgroup('Size & Position',
      h('div', { class: 'rimg__col' },
        h('label', { class: 'rimg__field' }, h('span', {}, 'Width'), widthIn, h('span', { class: 'rimg__unit' }, '%')),
        posSel)),
  ];
}

export const syncImageControl = (el, it, img, isCropping, force = false) => {
  if (it.imgOnlyCrop) el.disabled = !isCropping;
  if (it.imgCanResetCrop) el.disabled = !img || (isDefaultCrop(img.crop) && !isCropping);
  if (it.imgSync && img) it.imgSync(img, force || document.activeElement !== el);
  if (it.imgPressed && img) el.setAttribute('aria-pressed', String(Boolean(it.imgPressed(img))));
};
