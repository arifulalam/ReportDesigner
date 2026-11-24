using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Data.Sqlite;
using Xunit;

namespace ReportDesigner.Tests
{
    public class EngineTests
    {
        // SQL source with an @Region parameter, one text field per row
        private const string Report = @"{
          ""version"":""1.0"",""name"":""people"",""dataSource"":""q"",
          ""dataSources"":[{""name"":""q"",""type"":""sql"",""connection"":""main"",""query"":""select Name, Region from People where Region = @Region order by Name""}],
          ""parameters"":[{""name"":""Region"",""type"":""string"",""defaultValue"":""EU""}],
          ""pageSetup"":{""size"":""A4"",""orientation"":""portrait"",""margins"":{""top"":20,""right"":20,""bottom"":20,""left"":20}},
          ""sections"":{""reportHeader"":{""height"":0,""items"":[]},""pageHeader"":{""height"":0,""items"":[]},
            ""details"":{""height"":14,""items"":[{""type"":""field"",""x"":0,""y"":0,""width"":200,""height"":14,""value"":""{Name}""}]},
            ""pageFooter"":{""height"":0,""items"":[]},""reportFooter"":{""height"":0,""items"":[]}}}";

        private const string Db = "Data Source=rd_test;Mode=Memory;Cache=Shared";
        // an open connection keeps the shared in-memory database alive for the whole test run
        private static readonly SqliteConnection Keep = CreateDb();

        private static SqliteConnection CreateDb()
        {
            var c = new SqliteConnection(Db);
            c.Open();
            using var cmd = c.CreateCommand();
            cmd.CommandText = "create table People(Name text, Region text); insert into People values('Ada','EU'),('Grace','US'),('Linus','EU');";
            cmd.ExecuteNonQuery();
            return c;
        }

        private static ReportEngine NewEngine()
        {
            GC.KeepAlive(Keep);
            var e = new ReportEngine();
            e.Connections.Register("main", () => new SqliteConnection(Db));
            return e;
        }

        [Fact]
        public void Renders_html_from_sqlite_with_default_parameter()
        {
            using var e = NewEngine();
            var html = e.RenderHtml(new ReportRequest(Report));
            Assert.Contains("Ada", html);
            Assert.Contains("Linus", html);
            Assert.DoesNotContain("Grace", html);
        }

        [Fact]
        public void Parameters_are_bound_by_name()
        {
            using var e = NewEngine();
            var html = e.RenderHtml(new ReportRequest(Report).Param("Region", "US"));
            Assert.Contains("Grace", html);
            Assert.DoesNotContain("Ada", html);
        }

        [Fact]
        public void Renders_pdf()
        {
            using var e = NewEngine();
            var pdf = e.RenderPdf(new ReportRequest(Report));
            Assert.True(pdf.Length > 100);
            Assert.Equal("%PDF-1.4", System.Text.Encoding.ASCII.GetString(pdf, 0, 8));
        }

        [Fact]
        public void Exports_excel_and_word_packages()
        {
            using var e = NewEngine();
            var xlsx = e.RenderXlsx(new ReportRequest(Report));
            var docx = e.RenderDocx(new ReportRequest(Report));
            Assert.Equal("PK", System.Text.Encoding.ASCII.GetString(xlsx, 0, 2));
            Assert.Equal("PK", System.Text.Encoding.ASCII.GetString(docx, 0, 2));
            Assert.Contains("xl/worksheets/sheet1.xml", System.Text.Encoding.GetEncoding(28591).GetString(xlsx));
            Assert.Contains("word/document.xml", System.Text.Encoding.GetEncoding(28591).GetString(docx));
        }

        [Fact]
        public void Database_errors_surface_as_ReportException()
        {
            using var e = new ReportEngine();
            e.Connections.Register("main", () => new SqliteConnection("Data Source=/no/such/dir/x.db;Mode=ReadOnly"));
            var ex = Assert.Throws<ReportException>(() => e.RenderHtml(new ReportRequest(Report)));
            Assert.Contains("q", ex.Message);
        }

        [Fact]
        public void Missing_connection_is_a_clear_error()
        {
            using var e = new ReportEngine();
            var ex = Assert.Throws<ReportException>(() => e.RenderHtml(new ReportRequest(Report)));
            Assert.Contains("not registered", ex.Message);
        }

        [Fact]
        public void Features_used_reports_tiers()
        {
            var json = ReportEngine.FeaturesUsed(Report);
            Assert.Contains("\"used\"", json);
        }

        [Fact]
        public void Disposed_engine_throws() 
        {
            var e = new ReportEngine();
            e.Dispose();
            Assert.Throws<ObjectDisposedException>(() => e.RenderHtml("{}"));
        }
    }
}
