window.liveSeller = function (main, api) {
  const box = document.createElement("details");
  box.style.cssText =
    "background:white;padding:20px;border-radius:14px;margin:16px 0;color:#154d39";
  box.innerHTML =
    '<summary style="cursor:pointer;font-weight:bold">ถ่ายทอดสดขายสินค้า • Facebook / YouTube</summary><section></section>';
  main.append(box);
  const panel = box.querySelector("section");
  const add = (parent, tag, label) => {
    const el = document.createElement(tag);
    el.textContent = label;
    parent.append(el);
    return el;
  };
  async function refresh() {
    panel.textContent = "กำลังอ่านรายการ…";
    try {
      const data = await api("GET", "/store/live");
      panel.textContent = "";
      for (const s of data.shows) {
        const item = add(panel, "div", "");
        add(item, "h3", s.title);
        add(
          item,
          "p",
          new Date(s.starts).toLocaleString("th-TH", {
            timeZone: "Asia/Bangkok",
          }) + " น. เวลาไทย",
        );
        const qr = add(item, "img", "");
        qr.src = s.qr;
        qr.alt = "QR สั่งซื้อ";
        qr.width = 180;
        const a = add(item, "a", "เปิดหน้าขาย");
        a.href = s.url;
        a.target = "_blank";
        a.rel = "noopener";
        const link = add(item, "input", "");
        link.readOnly = true;
        link.value = s.url;
        link.style.width = "100%";
        link.onclick = () => link.select();
        const copy = add(item, "button", "คัดลอกลิงก์");
        copy.type = "button";
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(s.url);
            copy.textContent = "คัดลอกแล้ว";
          } catch {
            link.select();
            copy.textContent = "กดคัดลอกจากช่องลิงก์";
          }
        };
        const stop = add(item, "button", "ปิดรายการ");
        stop.type = "button";
        stop.onclick = async () => {
          if (!confirm("ปิดหน้าขายรายการนี้? คำสั่งซื้อเดิมยังอยู่")) return;
          stop.disabled = true;
          try {
            await api("POST", "/store/live/" + s.id + "/cancel", {});
            await refresh();
          } catch {
            stop.disabled = false;
            alert("ปิดไม่สำเร็จ โปรดโหลดใหม่");
          }
        };
      }
      const f = add(panel, "form", "");
      f.innerHTML =
        "<h3>สร้างรายการใหม่</h3><p>ใช้ลิงก์วิดีโอ Facebook หรือ YouTube ที่เปิดสาธารณะ กำหนดเวลาไทยได้ไม่เกิน 12 ชั่วโมง</p>";
      function field(name, type) {
        const l = add(f, "label", name);
        l.style.display = "block";
        const i = add(l, "input", "");
        i.type = type;
        i.required = true;
        i.style.cssText = "display:block;width:100%;padding:10px;margin:6px 0";
        return i;
      }
      const title = field("ชื่อรายการ", "text"),
        url = field("ลิงก์วิดีโอ", "url"),
        start = field("เริ่ม", "datetime-local"),
        end = field("ปิด", "datetime-local");
      title.maxLength = 100;
      title.minLength = 3;
      url.placeholder = "https://www.youtube.com/watch?v=…";
      add(f, "h4", "เลือกสินค้า 1–20 รายการ • รหัส A01 เป็นต้นไปตามลำดับด้านล่าง");
      data.goods.forEach((p) => {
        const l = add(f, "label", "");
        l.style.display = "block";
        const i = add(l, "input", "");
        i.type = "checkbox";
        i.disabled = Number(p.available) < Number(p.min_qty);
        i.value = p.product_id + "/" + p.branch_id;
        l.append(
          " " +
            p.name +
            " · สาขา " +
            p.branch_id.slice(0, 8) +
            " · เหลือ " +
            p.available +
            " " +
            p.unit,
        );
      });
      let category, queue, prep;
      if (data.categories) {
        const select = (name) => {
          const l = add(f, "label", name);
          l.style.display = "block";
          const s = add(l, "select", "");
          s.style.cssText =
            "display:block;width:100%;padding:10px;margin:6px 0";
          return s;
        };
        category = select("กลุ่มผู้ขาย / สินค้า");
        for (const [k, v] of Object.entries(data.categories))
          add(category, "option", v).value = k;
        category.value = "other";
        queue = select("คิวรถมหาชัยที่แนะนำ (ยังไม่จองรถ)");
        add(queue, "option", "ไม่ระบุคิว").value = "";
        for (const q of data.queues)
          add(
            queue,
            "option",
            q.name +
              " • " +
              q.open_days
                .map((i) => "อา จ อ พ พฤ ศ ส".split(" ")[i])
                .join(" ") +
              " • ปิดรับ " +
              q.cutoff +
              " ออก " +
              q.depart +
              (q.cold ? " • รถเย็น" : ""),
          ).value = q.queue_id;
        prep = field("เวลาแพ็กและนำของไปถึงคิว (นาที)", "number");
        prep.min = 1;
        prep.max = 720;
        prep.value = 90;
        queue.onchange = () => {
          prep.disabled = !queue.value;
          prep.parentElement.hidden = prep.disabled;
          prep.parentElement.style.display = prep.disabled ? "none" : "block";
        };
        queue.onchange();
        add(
          f,
          "p",
          "เลือกคิวได้เมื่อทุกสาขาเปิดฝากส่ง และมีเวลาแพ็กและเดินทางถึงคิวก่อนปิดรับในวันปิดขาย",
        );
      }
      const submit = add(f, "button", "เผยแพร่รายการและสร้าง QR");
      submit.className = "btn btn-primary";
      const msg = add(f, "p", "");
      msg.role = "status";
      f.onsubmit = async (e) => {
        e.preventDefault();
        const items = Array.from(
          f.querySelectorAll("input[type=checkbox]:checked"),
          (i) => i.value,
        );
        if (!items.length || items.length > 20) {
          msg.textContent = "เลือก 1–20 รายการ";
          return;
        }
        submit.disabled = true;
        try {
          await api("POST", "/store/live", {
            title: title.value,
            url: url.value,
            starts: start.value + "+07:00",
            ends: end.value + "+07:00",
            items,
            ...(category ? { category: category.value } : {}),
            ...(queue?.value
              ? { queue_id: queue.value, prep_minutes: Number(prep.value) }
              : {}),
          });
          await refresh();
        } catch {
          submit.disabled = false;
          msg.textContent =
            "เผยแพร่ไม่สำเร็จ ตรวจวันเดินรถ เวลาปิดรับ การฝากส่งของสาขา ลิงก์ และสต็อก แล้วโหลดรายการใหม่ก่อนลองอีกครั้ง";
        }
      };
    } catch {
      panel.textContent = "ยังไม่เปิดบริการ หรือโหลดข้อมูลไม่ได้ ลองปิดแล้วเปิดเมนูอีกครั้ง";
    }
  }
  box.ontoggle = () => {
    if (box.open) refresh();
  };
};
