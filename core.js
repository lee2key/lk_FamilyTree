(function (root) {
  'use strict';
  function parse(text, {allowEmpty = false} = {}) {
    const records = [], stack = [], warnings = [];
    for (const line of text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
      const m = line.match(/^(\d+)\s+(?:(@[^@]+@)\s+)?([\w_]+)(?:\s(.*))?$/);
      if (!m) { if (line.trim()) warnings.push('Нераспознанная строка'); continue; }
      const level = +m[1], node = { id: m[2], tag: m[3], value: m[4] || '', children: [] };
      while (stack.length && stack.at(-1).level >= level) stack.pop();
      const parent = stack.at(-1)?.node;
      if ((node.tag === 'CONT' || node.tag === 'CONC') && parent) {
        parent.value += (node.tag === 'CONT' ? '\n' : '') + node.value;
        stack.push({level, node: parent}); continue;
      }
      (parent ? parent.children : records).push(node); stack.push({level, node});
    }
    const byId = new Map(records.filter(n => n.id).map(n => [n.id,n]));
    const child = (n,t) => n?.children.find(c => c.tag === t);
    const val = (n,t) => child(n,t)?.value || '';
    const resolve = n => byId.get(n?.value) || n;
    const people = new Map(), families = [];
    for (const n of records.filter(n => n.tag === 'INDI')) {
      const name = child(n,'NAME');
      const birth = child(n,'BIRT');
      const deathRecord = child(n,'DEAT');
      const death = deathRecord?.value === 'N' ? null : deathRecord;
      const status = death ? 'dead' : deathRecord?.value === 'N' || val(n, '_LIVING') === 'Y' ? 'alive' : 'unknown';
      const media = n.children.filter(c => c.tag === 'OBJE').flatMap(c => resolve(c)?.children.filter(x => x.tag === 'FILE').map(x => x.value) || []);
      people.set(n.id,{id:n.id,name:(name?.value || 'Без имени').replace(/\//g,'').trim(), surname:val(name,'SURN') || name?.value.match(/\/([^/]*)\//)?.[1] || '',sex:val(n,'SEX'),birth:val(birth,'DATE'),birthPlace:val(birth,'PLAC'),death:val(death,'DATE'),deathPlace:val(death,'PLAC'),deceased:!!death,status,media,notes:n.children.filter(c=>c.tag==='NOTE').map(c=>resolve(c)?.value || '').join('\n\n'),raw:n,parents:[],unions:[]});
    }
    for (const n of records.filter(n => n.tag === 'FAM')) {
      const refs = tag => n.children.filter(c=>c.tag===tag).map(c=>c.value);
      const f = {id:n.id,partners:[...refs('HUSB'),...refs('WIFE')],children:refs('CHIL'),marriage:val(child(n,'MARR'),'DATE')};
      for(const p of people.values()) {
        if(p.raw.children.some(c=>c.tag==='FAMC' && c.value===n.id) && !f.children.includes(p.id)) f.children.push(p.id);
        if(p.raw.children.some(c=>c.tag==='FAMS' && c.value===n.id) && !f.partners.includes(p.id)) f.partners.push(p.id);
      }
      for(const id of [...f.partners,...f.children]) if(!people.has(id)) warnings.push('Отсутствует запись '+id);
      f.partners=f.partners.filter(id=>people.has(id)); f.children=f.children.filter(id=>people.has(id));
      f.partners.forEach(id=>people.get(id).unions.push(f)); f.children.forEach(id=>people.get(id).parents.push(f)); families.push(f);
    }
    if (!people.size && (!allowEmpty || records[0]?.tag !== 'HEAD' || records.at(-1)?.tag !== 'TRLR')) {
      throw Error('В файле не найдены записи людей (INDI). Выберите файл GEDCOM.');
    }
    return {people,families,warnings:[...new Set(warnings)],header:records.find(n=>n.tag==='HEAD')};
  }
  function layout(data, ids = new Set(data.people.keys()), anchor, referencePositions) {
    const parents = new Map([...ids].map(id => [id, id]));
    function find(id) {
      let root = id;
      while (parents.get(root) !== root) root = parents.get(root);
      while (id !== root) {
        const next = parents.get(id);
        parents.set(id, root);
        id = next;
      }
      return root;
    }

    // Partners share a row. Within a family, each parent-to-child link advances one generation.
    for (const family of data.families) {
      const partners = family.partners.filter(id => ids.has(id));
      for (const partner of partners.slice(1)) parents.set(find(partner), find(partners[0]));
      if (!family.partners.length) {
        const siblings = family.children.filter(id => ids.has(id));
        for (const sibling of siblings.slice(1)) parents.set(find(sibling), find(siblings[0]));
      }
    }
    const groups = new Map(), memberGroups = new Map();
    for (const id of ids) {
      const root = find(id);
      if (!groups.has(root)) {
        groups.set(root, {members:[], next:new Set(), prev:new Set(), childMembers:new Set(), parentMembers:new Set()});
      }
      const group = groups.get(root);
      memberGroups.set(id, group);
      group.members.push(id);
    }

    let cyclic = false;
    for (const family of data.families) {
      const children = family.children.filter(id => ids.has(id));
      for (const parent of family.partners.filter(id => ids.has(id))) {
        const from = memberGroups.get(parent);
        for (const child of children) {
          const to = memberGroups.get(child);
          if (from === to) {
            cyclic = true;
            continue;
          }
          from.next.add(to);
          from.childMembers.add(child);
          to.prev.add(from);
          to.parentMembers.add(parent);
        }
      }
    }

    const rowSpacing = 390;
    const focus = memberGroups.get(anchor);
    const order = focus ? [focus, ...[...groups.values()].filter(group => group !== focus)] : [...groups.values()];
    for (const start of order) {
      if (start.rank !== undefined) continue;
      start.rank = 0;
      const component = [start];
      for (const group of component) {
        for (const [neighbors, step] of [[group.prev, -1], [group.next, 1]]) {
          for (const neighbor of neighbors) {
            if (neighbor.rank !== undefined) continue;
            neighbor.rank = group.rank + step;
            component.push(neighbor);
          }
        }
      }

      // If a person is reachable at several depths, keep parents above children.
      // In the usual case, the one-generation steps already satisfy every link.
      const incoming = new Map(component.map(group => [group, group.prev.size]));
      const sorted = component.filter(group => !group.prev.size);
      for (const group of sorted) {
        for (const child of group.next) {
          const count = incoming.get(child) - 1;
          incoming.set(child, count);
          if (!count) sorted.push(child);
        }
      }
      if (sorted.length !== component.length) {
        cyclic = true;
      } else {
        for (const group of sorted.reverse()) {
          for (const child of group.next) group.rank = Math.min(group.rank, child.rank - 1);
        }
      }
      const top = component.reduce((min, group) => Math.min(min, group.rank), 0);
      for (const group of component) group.rank -= top;
    }

    if (referencePositions && order.length) {
      for (const group of order) {
        const reference = referencePositions.get(group.members[0]);
        if (reference) group.rank = reference.y / rowSpacing;
      }
      const top = order.reduce((min, group) => Math.min(min, group.rank), Infinity);
      for (const group of order) group.rank -= top;
    }

    const rows = [];
    const offsets = new Map();
    for (const group of groups.values()) {
      (rows[group.rank] ||= []).push(group);
      group.members.forEach((id, index) => offsets.set(id, (index - (group.members.length - 1) / 2) * 240));
    }

    function place() {
      for (const row of rows) {
        if (!row) continue;
        let x = 0;
        for (const group of row) {
          group.x = x + group.members.length * 120;
          x += group.members.length * 240 + 80;
        }
        for (const group of row) group.x -= x / 2;
      }
    }

    const xOf = id => memberGroups.get(id).x + offsets.get(id);
    place();
    for (let pass = 0; pass < 6; pass++) {
      const downward = pass % 2 === 0;
      for (const row of downward ? rows : [...rows].reverse()) {
        if (!row) continue;
        const scores = new Map(row.map(group => {
          const relatives = downward ? group.parentMembers : group.childMembers;
          let sum = 0;
          for (const id of relatives) sum += xOf(id);
          return [group, relatives.size ? sum / relatives.size : group.x];
        }));
        row.sort((a, b) => scores.get(a) - scores.get(b));
      }
      place();
    }

    const positions = new Map();
    for (const group of groups.values()) {
      for (const id of group.members) positions.set(id, {x:xOf(id), y:group.rank * rowSpacing});
    }
    return {positions,cyclic};
  }
  function isBloodChild(person, family) {
    const records = person.raw?.children || [];
    const parentLink = records.find(record => record.tag === 'FAMC' && record.value === family.id);
    const pedigree = parentLink?.children.find(record => record.tag === 'PEDI')?.value.trim().toLowerCase();
    if (pedigree) return pedigree === 'birth';
    return !records.some(record => record.tag === 'ADOP' &&
      record.children.some(link => link.tag === 'FAMC' && link.value === family.id));
  }

  function walkBlood(data, starts, upwards) {
    const visited = new Set(starts);
    const queue = [...visited];
    for (const id of queue) {
      const person = data.people.get(id);
      for (const family of upwards ? person.parents : person.unions) {
        if (upwards && !isBloodChild(person, family)) continue;
        for (const next of upwards ? family.partners : family.children) {
          if (visited.has(next)) continue;
          if (!upwards && !isBloodChild(data.people.get(next), family)) continue;
          visited.add(next);
          queue.push(next);
        }
      }
    }
    for (const id of starts) visited.delete(id);
    return visited;
  }

  function bloodGroups(data, id) {
    const person = data.people.get(id);
    const ancestors = walkBlood(data, [id], true);
    const descendants = walkBlood(data, [id], false);
    const peers = new Set();
    const siblingsOf = family => {
      for (const sibling of family.children) {
        if (sibling !== id && isBloodChild(data.people.get(sibling), family)) peers.add(sibling);
      }
    };
    for (const family of person.parents) {
      if (!isBloodChild(person, family)) continue;
      siblingsOf(family);
      for (const parent of family.partners) {
        for (const otherFamily of data.people.get(parent).unions) siblingsOf(otherFamily);
      }
    }
    const partial = walkBlood(data, [...ancestors, ...peers], false);
    partial.delete(id);
    for (const direct of [ancestors, descendants, peers]) {
      for (const relative of direct) partial.delete(relative);
    }
    return {ancestors, descendants, peers, partial};
  }

  function selectBloodGroups(data, id, groups, filters) {
    const visible = new Set([id]);
    for (const kind of ['ancestors', 'descendants', 'peers', 'partial']) {
      if (filters[kind]) for (const relative of groups[kind]) visible.add(relative);
    }
    if (filters.spouses) {
      // Only expand once from the anchor and the selected blood relatives.
      for (const relative of [...visible]) {
        for (const family of data.people.get(relative).unions) {
          for (const partner of family.partners) visible.add(partner);
        }
      }
    }
    return visible;
  }

  function bloodRelatives(data, id) {
    if (!data.people.has(id)) return new Set();
    return selectBloodGroups(data, id, bloodGroups(data, id), {ancestors:true, descendants:true, peers:true});
  }

  function subset(data,id,mode){if(mode==='all')return new Set(data.people.keys());if(mode==='blood')return bloodRelatives(data,id);const seen=new Set([id]);let queue=[id];for(let i=0;i<queue.length;i++){const p=data.people.get(queue[i]);const fs=mode==='ancestors'?p.parents:p.unions;for(const f of fs)for(const next of mode==='ancestors'?f.partners:f.children)if(!seen.has(next)){seen.add(next);queue.push(next);}}if(mode==='descendants')for(const pid of [...seen])for(const f of data.people.get(pid).unions)f.partners.forEach(x=>seen.add(x));return seen;}
  root.GedCore={parse,layout,subset,isBloodChild,bloodGroups,selectBloodGroups}; if(typeof module!=='undefined')module.exports=root.GedCore;
})(typeof window==='undefined'?globalThis:window);
