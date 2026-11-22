package dev.reportdesigner;

/** The engine rejected the request (bad report, missing data, licence, data source failure). */
public class ReportException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    public ReportException(String message) { super(message); }
}
