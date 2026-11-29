import {
  LayoutDashboard,
  ShoppingCart,
  Factory as FactoryIcon,
  Package,
  Boxes,
  Receipt,
  Wallet,
  Users,
  Truck,
  UserCog,
  FileBarChart,
  ClipboardList,
  Calculator,
  PackageCheck,
  HandCoins,
  FileStack,
  Landmark,
  Undo2,
  LayoutGrid,
  Warehouse,
  Settings,
  Megaphone,
} from "lucide-react";
import { type ModuleKey } from "@/lib/permissions";

// The app's navigation tree. Lives here rather than in app-sidebar.tsx so the
// sidebar and the per-user "Page access" grid on the Roles & Permissions page
// read the same definition instead of keeping copies that could drift.
// `tabs` names the real sub-tab (or independently-grantable action) behind
// each module in `modules`, purely for the per-user Page Access grid
// (src/components/permissions/user-page-access.tsx) to render a page's tabs
// nested under it. It's optional and additive -- `modules` alone still drives
// sidebar visibility (app-sidebar.tsx), so leaving `tabs` off changes nothing.
export type NavItem = { title: string; url: string; icon: typeof LayoutDashboard } & (
  | { module: ModuleKey; modules?: never; tabs?: never }
  | {
      modules: ModuleKey[];
      module?: never;
      tabs?: { label: string; module: ModuleKey }[];
    }
);

// Mirrors the recommended nav tree (§10): Operations / Procurement / Finance /
// Logistics / Reports / Administration. Sub-items that don't have their own
// page reuse an existing route under a department-appropriate label rather
// than duplicating a page — see the duplicate-page audit before this change.
// (Finance used to carry an "Invoices" entry that just re-pointed at Sales;
// removed as a redundant duplicate link rather than a real page.)
// "Inventory" = raw materials, "Store" = finished goods, matching the
// Inventory/Store dashboard split in §11. "Inventory Overview" is a separate,
// newer read-only page combining both for the active factory.
export const nav: { section: string; items: NavItem[] }[] = [
  {
    section: "Overview",
    items: [
      { title: "Dashboard", url: "/dashboard", icon: LayoutDashboard, module: "dashboard" },
      { title: "Updates & Requests", url: "/updates", icon: Megaphone, module: "updates" },
    ],
  },
  {
    section: "Operations",
    items: [
      { title: "Sales", url: "/sales", icon: ShoppingCart, module: "sales" },
      { title: "Sales Returns", url: "/sales-returns", icon: Undo2, module: "sales-returns" },
      { title: "Production", url: "/production", icon: FactoryIcon, module: "production" },
      {
        title: "Production Requests",
        url: "/production-requests",
        icon: ClipboardList,
        module: "production-requests",
      },
      {
        title: "Inventory Overview",
        url: "/inventory",
        icon: Warehouse,
        modules: ["raw-materials", "finished-goods"],
        tabs: [
          { label: "Raw Materials", module: "raw-materials" },
          { label: "Finished Products", module: "finished-goods" },
        ],
      },
      { title: "Inventory", url: "/raw-materials", icon: Boxes, module: "raw-materials" },
      { title: "Store", url: "/finished-goods", icon: Package, module: "finished-goods" },
      {
        title: "Marketers/Distributors",
        url: "/distribution",
        icon: Truck,
        module: "distribution",
      },
      { title: "Product Settings", url: "/costing", icon: Calculator, module: "costing" },
    ],
  },
  {
    section: "Procurement",
    items: [
      {
        title: "Procurement",
        url: "/procurement",
        icon: FileStack,
        modules: ["production-requests", "purchase-orders"],
        tabs: [
          { label: "Purchase Requests", module: "production-requests" },
          { label: "Purchase Orders", module: "purchase-orders" },
        ],
      },
    ],
  },
  {
    section: "Finance",
    items: [
      { title: "Account Overview", url: "/finance", icon: Landmark, module: "finance" },
      {
        title: "Payments",
        url: "/cash-ledger",
        icon: Wallet,
        modules: ["payments", "receipts-payments", "cash-flow", "debts"],
        tabs: [
          { label: "Overview", module: "cash-flow" },
          { label: "Ledger", module: "receipts-payments" },
          { label: "Debts", module: "debts" },
          { label: "Record & Approve Payments", module: "payments" },
        ],
      },
      { title: "Financial Reports", url: "/reports", icon: FileBarChart, module: "reports" },
      { title: "Expenses", url: "/expenses", icon: Receipt, module: "expenses" },
      { title: "Payroll", url: "/payroll", icon: HandCoins, module: "payroll" },
    ],
  },
  {
    section: "Logistics",
    items: [
      {
        title: "Vehicles, Drivers & Deliveries",
        url: "/logistics",
        icon: PackageCheck,
        module: "logistics",
      },
    ],
  },
  {
    section: "Reports",
    items: [{ title: "All Reports", url: "/reports", icon: FileBarChart, module: "reports" }],
  },
  {
    section: "Directory",
    items: [
      { title: "Customers", url: "/customers", icon: Users, module: "customers" },
      { title: "Suppliers", url: "/suppliers", icon: Truck, module: "suppliers" },
      { title: "Employees", url: "/employees", icon: UserCog, module: "employees" },
    ],
  },
  {
    section: "Administration",
    items: [
      // The Admin Panel consolidates Users, Pending, Permissions, Audit Log,
      // and Auth Users into one tabbed page to keep the sidebar short.
      // Settings gets its own entry here since nothing else links to it.
      { title: "Admin Panel", url: "/admin", icon: LayoutGrid, module: "users" },
      { title: "System Settings", url: "/settings", icon: Settings, module: "settings" },
    ],
  },
];
