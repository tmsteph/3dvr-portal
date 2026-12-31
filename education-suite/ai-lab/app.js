export const jobs = [
  {id:"A", category:"audio", hours:3, revenue:120, status:"paid"},
  {id:"B", category:"video", hours:5, revenue:250, status:"pending"},
  {id:"C", category:"audio", hours:4, revenue:200, status:"paid"},
  {id:"D", category:"setup", hours:2, revenue:80, status:"pending"},
  {id:"E", category:"audio", hours:6, revenue:360, status:"paid"},
  {id:"F", category:"video", hours:4, revenue:180, status:"paid"}
];
export function analyze(rows) {
  if (!rows.length) throw new Error("No jobs to analyze");
  for (const row of rows) {
    if (!Number.isFinite(row.hours) || row.hours <= 0 || !Number.isFinite(row.revenue) || row.revenue < 0 || !["paid","pending"].includes(row.status)) throw new Error("Invalid job record");
  }
  const hours = rows.reduce((sum,row)=>sum+row.hours,0);
  const billed = rows.reduce((sum,row)=>sum+row.revenue,0);
  const paid = rows.filter(row=>row.status==="paid").reduce((sum,row)=>sum+row.revenue,0);
  return {hours,billed,paid,pending:billed-paid,rate:Number((billed/hours).toFixed(2))};
}
if (typeof document !== "undefined") {
  const result = document.getElementById("result");
  document.getElementById("calculate").addEventListener("click",()=>{
    try {
      const rows = jobs.map(row=>({...row,status:row.id==="B" && document.getElementById("paid-b").checked ? "paid" : row.status}));
      const report = analyze(rows);
      result.textContent = `Hours: ${report.hours}; billed: $${report.billed}; paid: $${report.paid}; pending: $${report.pending}; billed/hour: $${report.rate.toFixed(2)}.`;
    } catch (error) { result.textContent = error.message; }
  });
}
