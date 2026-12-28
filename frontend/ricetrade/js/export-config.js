const ExportPortal = (() => {
  const products = new Map([
    ['milled',{label:'ข้าวสาร',code:'RICE'}], ['beans',{label:'ถั่วชนิดต่าง ๆ',code:'EXPORT-BEANS'}],
    ['mung',{label:'ถั่วเขียว',code:'EXPORT-MUNG'}], ['redbean',{label:'ถั่วแดง',code:'EXPORT-RED-BEAN'}],
    ['corn',{label:'ข้าวโพดเลี้ยงสัตว์',code:'FEED-CORN'}], ['cassava',{label:'มันสำปะหลังเส้น',code:'FEED-TAPIOCA'}]
  ]);
  const pages = new Map([
    ['forecast','forecast'],['points','points'],['sources','sources'],['offers','exporter'],
    ['negotiation','negotiation'],['masterpo','masterpo'],['inspection','inspection'],['receive','exporter'],
    ['shipping','shipping'],['track','exporter'],['billing','billing'],['reports','reports'],
    ['order','exporter'],['prices','prices'],['overview','overview']
  ]);
  const q = new URLSearchParams(location.search);
  const task = pages.has(q.get('task')) ? q.get('task') : '';
  const product = products.has(q.get('product')) ? q.get('product') : '';
  const active = q.get('via') === 'exporter' && !!task && !q.has('feedPage') && !q.has('millPage');
  const page = active ? pages.get(task) : '';
  function material(view, catalog) {
    if (page !== view || !product) return null;
    return catalog.find(item=>item.code===products.get(product).code) || null;
  }
  return {products,pages,task,product,active,page,material};
})();