'use strict';
const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let data=null, layoutAnchor=null, positions=new Map(), selected=null, scale=1, tx=0,ty=0, photos=new Map(), photoUrls=[], toastTimer;
const months={JAN:'янв',FEB:'фев',MAR:'мар',APR:'апр',MAY:'май',JUN:'июн',JUL:'июл',AUG:'авг',SEP:'сен',OCT:'окт',NOV:'ноя',DEC:'дек'};
const date=s=>s.replace(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|ABT|BEF|AFT|BET|AND|CAL|EST)\b/g,m=>months[m]||({ABT:'ок.',BEF:'до',AFT:'после',BET:'между',AND:'и',CAL:'расч.',EST:'предп.'}[m]));
const monthCodes = Object.keys(months);
const yearWord = new Intl.PluralRules('ru');

function exactGedDate(text) {
  const match = /^(\d{1,2}) ([A-Z]{3}) (\d{4})$/.exec(text);
  if (!match) return null;
  const [, day, code, year] = match;
  const month = monthCodes.indexOf(code);
  if (month < 0 || +year === 0) return null;
  const result = new Date(0);
  result.setFullYear(+year, month, +day);
  result.setHours(0, 0, 0, 0);
  return result.getMonth() === month && result.getDate() === +day ? result : null;
}

function age(person) {
  const birth = exactGedDate(person.birth);
  const end = person.deceased ? exactGedDate(person.death) : new Date();
  if (!birth || !end || end < birth) return '';

  let years = end.getFullYear() - birth.getFullYear();
  if (end.getMonth() < birth.getMonth() ||
    (end.getMonth() === birth.getMonth() && end.getDate() < birth.getDate())) years--;
  if (!person.deceased && years > 120) return '';
  const unit = {one: 'год', few: 'года', many: 'лет'}[yearWord.select(years)] || 'лет';
  return years + ' ' + unit;
}
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,6500);}
function transform(){$('scene').style.transform=`translate(${tx}px,${ty}px) scale(${scale})`;$('scale').textContent=Math.round(scale*100)+'%';}
function zoom(factor,x=$('viewport').clientWidth/2,y=$('viewport').clientHeight/2){const next=Math.max(.025,Math.min(2.5,scale*factor));tx=x-(x-tx)*next/scale;ty=y-(y-ty)*next/scale;scale=next;transform();}
function canvasArea() {
  const viewport = $('viewport'), panel = $('details');
  const width = viewport.clientWidth, height = viewport.clientHeight;
  const occupiedLeft = panel.hidden ? 0 : panel.offsetLeft + panel.offsetWidth + 16;
  const filters = $('blood-filters');
  const occupiedRight = filters.hidden ? 0 : width - filters.offsetLeft + 16;
  const left = width - occupiedLeft - occupiedRight >= 250 ? occupiedLeft : 0;
  const right = width - left - occupiedRight >= 250 ? occupiedRight : 0;
  return {left, width: width - left - right, height};
}

function fit() {
  if (!positions.size) return;
  const ps = [...positions.values()];
  const minX = Math.min(...ps.map(p => p.x)) - 110;
  const maxX = Math.max(...ps.map(p => p.x)) + 110;
  const minY = Math.min(...ps.map(p => p.y)) - 60;
  const maxY = Math.max(...ps.map(p => p.y)) + 240;
  const area = canvasArea();
  scale = Math.max(.025, Math.min(1, (area.width - 48) / (maxX - minX), (area.height - 86) / (maxY - minY)));
  tx = area.left + area.width / 2 - (minX + maxX) / 2 * scale;
  ty = (area.height - 40) / 2 - (minY + maxY) / 2 * scale;
  transform();
}

function focus(id) {
  const person = positions.get(id);
  if (!person) return;
  const area = canvasArea();
  scale = Math.max(scale, .75);
  tx = area.left + area.width / 2 - person.x * scale;
  ty = area.height / 2 - (person.y + 75) * scale;
  transform();
}
function normalizeMediaPath(path) {
  try { path = decodeURIComponent(path); } catch {}
  return path.replace(/\\/g, '/').replace(/^\.\//, '').trim().toLowerCase();
}

function photoFor(person) {
  for (const path of person.media) {
    const url = photos.get(normalizeMediaPath(path));
    if (url) return url;
  }
  return '';
}
const lifeIcons = {
  birth: '<svg class="life-icon" data-icon="birth" viewBox="0 0 16 16" aria-hidden="true"><path d="m8 1 2.1 4.3 4.7.7-3.4 3.3.8 4.7L8 11.8 3.8 14l.8-4.7L1.2 6l4.7-.7z"/></svg>',
  death: '<svg class="life-icon" data-icon="death" viewBox="0 0 16 16" aria-hidden="true"><path d="M8.2 1c.1 1.5 2 2.1 2 3.9a2.2 2.2 0 0 1-4.4 0c0-1.3 1.3-2.2 2.4-3.9Z"/><path d="M5 8h6v6.5H5z"/></svg>'
};

function lifeDate(kind, value, suffix = '') {
  if (!value) return '';
  return `<span class="life-date">${lifeIcons[kind]}<span>${esc(date(value) + suffix)}</span></span>`;
}

function cardDates(person) {
  const years = age(person);
  const birth = lifeDate('birth', person.birth);
  const lastLine = person.deceased
    ? lifeDate('death', person.death || '?', years ? ` (${years})` : '')
    : person.status === 'unknown'
      ? `<span>Неизвестно${years ? ` (${years})` : ''}</span>`
      : years ? `<span>${years}</span>` : '';
  return birth || lastLine ? `<span class="date card-dates">${birth}${lastLine}</span>` : '';
}

function portrait(p){const url=photoFor(p);return `<span class="portrait"><svg viewBox="0 0 70 70" aria-hidden="true"><path d="M${p.sex==='F'?'20 31 Q13 7 35 6 Q57 7 50 32 L55 41 L42 44 L42 48 Q62 51 64 69 H6 Q8 51 28 48 L28 44 L15 41 Z':'22 29 Q17 7 35 6 Q53 7 48 29 Q47 40 42 43 L42 49 Q64 52 66 69 H4 Q6 52 28 49 L28 43 Q23 39 22 29 Z'}"/></svg>${url?`<img src="${esc(url)}" alt="">`:''}</span>`;}
function personCardName(person, multiline = false) {
  const birthSurname = GedEdit.birthSurnameOf(person.raw);
  if (!birthSurname) {
    if (multiline && person.surname && person.name.includes(person.surname)) {
      return person.surname + '\n' + person.name.replace(person.surname, '').trim();
    }
    return person.name;
  }
  const {surname, given, patronymic} = GedEdit.nameParts(person.raw);
  const rawName = person.raw.children.find(node => node.tag === 'NAME')?.value || '';
  const suffix = rawName.match(/^[^/]*\/[^/]*\/(.*)$/)?.[1].trim();
  const familyName = [surname, '(' + birthSurname + ')'].filter(Boolean).join(' ');
  return [familyName, [given, patronymic, suffix].filter(Boolean).join(' ')]
    .filter(Boolean).join(multiline ? '\n' : ' ');
}
const cardIcons = {
  blood: '<path d="M12 2C9 7 5 11 5 15a7 7 0 0 0 14 0c0-4-4-8-7-13Z"/><path d="M8.5 15.5a3.5 3.5 0 0 0 3 3.5"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="m4 16 0 4 4 0L20 8l-4-4L4 16Zm9.5-9.5 4 4"/>'
};
let showCardActions = false;
let bloodAnchor = null;
let bloodContext = null;
const filterNames = ['ancestors', 'descendants', 'peers', 'spouses', 'partial'];

function cardActions(pos, id, onlyBlood) {
  const blood = id === bloodAnchor;
  const button = (action, label) => `<button type="button" data-card-action="${action}" title="${label}" aria-label="${label}"${action === 'blood' ? ` aria-pressed="${blood}"` : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${cardIcons[action]}</svg></button>`;
  const label = blood ? 'Выключить фильтр кровных родственников' :
    bloodAnchor ? 'Показать кровных родственников этого человека' : 'Показать кровных родственников';
  const otherActions = onlyBlood ? '' : button('add', 'Добавить родственника или партнёра') + button('edit', 'Редактировать карточку');
  return `<div class="card-actions" data-owner="${esc(id)}" role="group" aria-label="${onlyBlood ? 'Активный фильтр кровных родственников' : 'Действия с выбранным человеком'}" style="left:${pos.x}px;top:${pos.y + 196}px">${button('blood', label)}${otherActions}</div>`;
}

function render() {
  if (!data) return;
  $('blood-filters').hidden = !bloodAnchor;
  let ids, families = data.families, referencePositions;
  if (bloodAnchor) {
    if (bloodContext?.data !== data || bloodContext.anchor !== bloodAnchor) {
      const groups = GedCore.bloodGroups(data, bloodAnchor);
      families = data.families.map(family => ({...family,
        children:family.children.filter(id => GedCore.isBloodChild(data.people.get(id), family))
      }));
      const allFilters = Object.fromEntries(filterNames.map(name => [name, true]));
      const contextIds = GedCore.selectBloodGroups(data, bloodAnchor, groups, allFilters);
      const reference = GedCore.layout({...data, families}, contextIds, bloodAnchor).positions;
      bloodContext = {data, anchor:bloodAnchor, groups, families, reference};
    }
    const filters = Object.fromEntries(filterNames.map(name => [name, $('blood-' + name).checked]));
    ({families, reference:referencePositions} = bloodContext);
    ids = GedCore.selectBloodGroups(data, bloodAnchor, bloodContext.groups, filters);
  } else {
    bloodContext = null;
    ids = new Set(data.people.keys());
  }
  const layout = GedCore.layout({...data, families}, ids, bloodAnchor || layoutAnchor, referencePositions);
  positions = layout.positions;
 $('cards').innerHTML = [...positions].map(([id, pos]) => {
   const person = data.people.get(id);
   const isSelected = id === selected;
   const fullActions = isSelected && showCardActions;
   const actions = fullActions || id === bloodAnchor ? cardActions(pos, id, !fullActions) : '';
   return `<button class="person ${person.sex==='M'?'male':person.sex==='F'?'female':''} ${isSelected?'selected':''}" data-id="${esc(id)}" style="left:${pos.x-92}px;top:${pos.y}px" aria-label="${esc(personCardName(person))}">${portrait(person)}<span class="name">${esc(personCardName(person,true))}</span>${cardDates(person)}</button>` + actions;
 }).join('');
 const lines = [], highlighted = [];
 const colors = ['#609d9b', '#709ad4', '#be8cc2', '#d39d73'];
 families.forEach((family, i) => {
   const partners = family.partners.filter(id => positions.has(id));
   const children = family.children.filter(id => positions.has(id));
   const starts = partners.map(id => positions.get(id));
   const fromPartner = partners.includes(selected);
   const color = colors[i % colors.length];
   function draw(d, active) {
     const layer = active ? highlighted : lines;
     layer.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${active ? 4.2 : 1.5}" stroke-linejoin="round"/>`);
   }
   if (!starts.length) {
     if (!family.partners.length && children.length > 1) {
       const siblings = children.map(id => positions.get(id));
       const xs = siblings.map(position => position.x);
       draw(`M ${Math.min(...xs)} ${siblings[0].y + 88} H ${Math.max(...xs)}`, children.includes(selected));
     }
     return;
   }
   const x = starts.reduce((sum, p) => sum + p.x, 0) / starts.length;
   const y = Math.max(...starts.map(p => p.y)) + 88;
   if (starts.length > 1) {
     draw(`M ${Math.min(...starts.map(p => p.x))} ${y} H ${Math.max(...starts.map(p => p.x))}`,
       fromPartner || children.includes(selected));
   }
   for (const id of children) {
     const child = positions.get(id);
     const bridge = child.y - 82 - (i % 4) * 9;
     draw(`M ${x} ${y} V ${bridge} H ${child.x} V ${child.y - 39}`, fromPartner || id === selected);
   }
 });
 $('lines').innerHTML = lines.join('') + highlighted.join('');
 if(layout.cyclic)toast('В данных есть циклические связи. Проверьте родительские семьи: поколения могут отображаться неточно.');
}
function details(id){selected=id;showCardActions=true;const p=data.people.get(id);$('details').hidden=false;const relative=(id,label='')=>`<button class="relative" data-relative="${esc(id)}">${label?`<small>${esc(label)}</small><br>`:''}${esc(data.people.get(id).name)} <span style="float:right">↗</span></button>`;
 const event=(kind,title,d,place)=>d||place?`<h3>${title}</h3><p>${lifeDate(kind,d)}${d&&place?'<br>':''}${esc(place)}</p>`:'';
 $('details-content').innerHTML=`<small>КАРТОЧКА РОДСТВЕННИКА · ${esc(id.replace(/@/g,''))}</small><h2>${esc(personCardName(p))}</h2>${editControls(p)}${event('birth','Рождение',p.birth,p.birthPlace)}${event('death','Смерть',p.death||(p.deceased?'?':''),p.deathPlace)}${p.parents.map((f,i)=>`<h3>Родительская семья${p.parents.length>1?' '+(i+1):''}</h3>${f.partners.map(id=>relative(id)).join('')}${f.children.filter(other=>other!==id).map(other=>relative(other,'Брат или сестра')).join('')}`).join('')}${p.unions.map(f=>`<h3>Семья${f.marriage?' · '+esc(date(f.marriage)):''}</h3>${f.partners.filter(x=>x!==id).map(x=>relative(x,'Партнёр в записи семьи')).join('')}${f.children.map(x=>relative(x,'Ребёнок')).join('')}`).join('')}${p.notes?`<h3>Заметки из файла</h3><p>${esc(p.notes)}</p>`:''}${p.media.length?`<h3>Фотографии</h3><p>${photoFor(p)?'Фотография подключена':'Поместите файл изображения в папку проекта и нажмите «Обновить фото».'}</p>`:''}<h3>Исходная запись GEDCOM</h3><small>Все поля сохранены для просмотра</small><pre style="white-space:pre-wrap;font-size:11px;overflow-wrap:anywhere">${esc(rawText(p.raw))}</pre>`;
 $('details-content').scrollTop=0;render();
}
function rawText(n,level=0){return `${level} ${n.id?n.id+' ':''}${n.tag} ${n.value}\n`+n.children.map(c=>rawText(c,level+1)).join('');}
function load(text,parsed=GedCore.parse(text)){data=parsed;resetEditor(text);selected=data.people.keys().next().value;showCardActions=false;bloodAnchor=null;layoutAnchor=selected;photoUrls.forEach(URL.revokeObjectURL);photoUrls=[];photos.clear();$('search').value='';$('results').hidden=true;$('details').hidden=true;$('welcome').hidden=true;render();fit();if(data.warnings.length)toast(data.warnings.join('; '));}
$('cards').onclick = event => {
  const action = event.target.closest('[data-card-action]');
  if (action) {
    const owner = action.closest('[data-owner]').dataset.owner;
    switch (action.dataset.cardAction) {
      case 'blood':
        bloodAnchor = bloodAnchor === owner ? null : owner;
        render();
        fit();
        $('cards').querySelector(bloodAnchor ? '[data-card-action="blood"][aria-pressed="true"]' : '[data-card-action="blood"]')?.focus({preventScroll:true});
        break;
      case 'add': startEdit(() => editPerson(null, owner)); break;
      case 'edit': startEdit(() => editPerson(owner)); break;
    }
    return;
  }
  const card = event.target.closest('[data-id]');
  if (card && (!moved || event.detail === 0)) details(card.dataset.id);
};
$('cards').addEventListener('error', event => {
  if (event.target.matches('.portrait img')) event.target.hidden = true;
}, true);
$('blood-filters').addEventListener('change', () => {
  if (!bloodAnchor) return;
  render();
  fit();
});
$('reset-blood-filters').onclick = () => {
  for (const name of filterNames) {
    const checkbox = $('blood-' + name);
    checkbox.checked = checkbox.defaultChecked;
  }
  bloodAnchor = null;
  render();
  fit();
  $('cards').querySelector('[data-card-action="blood"]')?.focus({preventScroll:true});
};
$('details').onclick = event => {
  const relative = event.target.closest('[data-relative]');
  if (!relative) return;
  details(relative.dataset.relative);
  if (!bloodAnchor) focus(selected);
};
$('close-details').onclick = () => { $('details').hidden = true; };
const detailsScroller = $('details-content');
let scrollIdle;
detailsScroller.addEventListener('scroll', () => {
  detailsScroller.classList.add('is-scrolling');
  clearTimeout(scrollIdle);
  scrollIdle = setTimeout(() => detailsScroller.classList.remove('is-scrolling'), 650);
}, {passive:true});
$('search').oninput=()=>{const query=$('search').value.trim().toLocaleLowerCase();if(!query||!data){$('results').hidden=true;return;}const found=[...data.people.values()].filter(p=>p.name.toLocaleLowerCase().includes(query));$('results').innerHTML=found.slice(0,60).map(p=>`<button data-result="${esc(p.id)}">${esc(p.name)}<small>${esc(date(p.birth)||'Дата рождения не указана')} · ${esc(p.id)}</small></button>`).join('')||'<p>Никого не найдено</p>';$('results').hidden=false;};
$('results').onclick = event => {
  const result = event.target.closest('[data-result]');
  if (!result) return;
  details(result.dataset.result);
  if (!bloodAnchor) focus(selected);
  $('results').hidden = true;
};
$('fit').onclick=fit;$('plus').onclick=()=>zoom(1.25);$('minus').onclick=()=>zoom(.8);$('help').onclick=()=>$('help-dialog').showModal();$('close-help').onclick=()=>$('help-dialog').close();
document.addEventListener('keydown',e=>{if($('edit-dialog').open)return;if(e.key==='Escape'){$('details').hidden=true;$('results').hidden=true;}if(/INPUT|SELECT|TEXTAREA/.test(e.target.tagName))return;if(e.key==='+'||e.key==='=')zoom(1.2);if(e.key==='-')zoom(1/1.2);if(e.key==='0')fit();});
const viewport = $('viewport');
const pointers = new Map();
let moved = false, lastPinch = 0;
viewport.onwheel=e=>{e.preventDefault();const r=viewport.getBoundingClientRect();zoom(Math.exp(-e.deltaY*.0015),e.clientX-r.left,e.clientY-r.top);};
viewport.addEventListener('mousedown', event => {
  if (event.button === 1) event.preventDefault(); // Disable the browser's middle-button autoscroll.
});
viewport.addEventListener('auxclick', event => {
  if (event.button === 1) event.preventDefault();
});
viewport.addEventListener('selectstart', event => event.preventDefault());
viewport.addEventListener('dragstart', event => event.preventDefault());

viewport.onpointerdown = event => {
  const middle = event.pointerType === 'mouse' && event.button === 1;
  if (event.button !== 0 && !middle) return;
  if (!middle && event.target.closest('.card-actions')) return;
  if (!pointers.size) moved = false;
  const card = event.target.closest('.person');
  const capture = middle ? viewport : card || viewport;
  capture.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, {x: event.clientX, y: event.clientY, mask: middle ? 4 : 1, capture});
  lastPinch = 0;
  if (middle) {
    event.preventDefault();
    viewport.classList.add('dragging');
  }
};

function endPan(event) {
  const pointer = pointers.get(event.pointerId);
  if (!pointer) return;
  pointers.delete(event.pointerId);
  if (pointer.capture.hasPointerCapture(event.pointerId)) pointer.capture.releasePointerCapture(event.pointerId);
  lastPinch = 0;
  if (!pointers.size) viewport.classList.remove('dragging');
}

viewport.onpointermove = event => {
  const pointer = pointers.get(event.pointerId);
  if (!pointer) return;
  if (event.pointerType === 'mouse' && !(event.buttons & pointer.mask)) {
    endPan(event);
    return;
  }
  const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
  if (!moved && pointers.size === 1 && Math.hypot(dx, dy) <= 4) return;
  moved = true;
  viewport.classList.add('dragging');
  pointer.x = event.clientX;
  pointer.y = event.clientY;
  if (pointers.size === 2) {
    const [a, b] = pointers.values();
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    const rect = viewport.getBoundingClientRect();
    if (lastPinch && distance) zoom(distance / lastPinch, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top);
    lastPinch = distance;
  } else if (pointers.size === 1) {
    tx += dx;
    ty += dy;
    transform();
  }
};
viewport.onpointerup = viewport.onpointercancel = viewport.onlostpointercapture = endPan;
document.ondragover=e=>e.preventDefault();document.ondrop=e=>{e.preventDefault();const file=[...e.dataTransfer.files].find(f=>/\.(ged|gedcom)$/i.test(f.name));if(file){if(projectDirectory)importGedFile(file);else toast('Сначала откройте или создайте папку проекта.');}else toast('Перетащите файл с расширением .ged');};window.addEventListener('resize',()=>{if(data)fit();});
